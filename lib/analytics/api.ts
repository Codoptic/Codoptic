import { z } from 'zod';
import { asOutsideAgent, type AgentId } from '@/lib/agents/outside/types';
import { allPrices, budgetSettings, budgetUse, saveBudgetSettings, setPrice } from './budgets';
import { refreshStale, withImported } from './combined';
import { forgetUsageBefore, usageReport, usageRows, type UsageRow } from './ledger';
import { USAGE_KINDS, type BudgetSettings, type TokenLimits, type UsageFilter } from './types';

/** The route handlers' shared logic. Routes only check who is asking and read the body. */

const FilterQuery = z.object({
  days: z.coerce.number().int().min(1).max(366).default(30),
  model: z.string().min(1).max(200).optional(),
  agent: z.custom<AgentId>((id) => id === 'codoptic' || Boolean(asOutsideAgent(id))).optional(),
  project: z.string().min(1).max(200).optional(),
  kind: z.enum(USAGE_KINDS).optional(),
  scope: z.enum(['own']).optional(),
});
const ExportQuery = FilterQuery.extend({ days: z.coerce.number().int().min(1).max(36_500).default(3650), format: z.enum(['csv', 'json']).default('csv') });

/** Reads the filter from a request's query string. A bad value is named, not guessed at. */
export function filterFrom(url: string): { ok: true; filter: UsageFilter } | { ok: false; message: string } {
  const parsed = FilterQuery.safeParse(Object.fromEntries(new URL(url).searchParams));
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the filter and try again.' };
  return { ok: true, filter: parsed.data };
}

export function usageView(filter: UsageFilter) {
  if (filter.scope === 'own') return usageReport(filter);
  refreshStale();
  return withImported(usageReport(filter));
}

const CSV_HEADER = ['day', 'time', 'kind', 'agent', 'provider', 'model', 'project', 'input_tokens', 'output_tokens', 'cached_tokens', 'usd', 'ms', 'tools', 'estimated', 'source'];

/** A cell that a spreadsheet would read as a formula is shown as text. */
function csvCell(value: string | number | boolean | null): string {
  const text = value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function rowCells(row: UsageRow): Array<string | number | boolean | null> {
  return [row.day, new Date(row.at).toISOString(), row.kind, row.agent, row.provider, row.model, row.project, row.inputTokens, row.outputTokens, row.cachedTokens, row.usd, row.ms, row.tools.join(';'), row.estimated, row.source];
}

/** The rows behind the page, as a file. Names and counts only: no id of a run or a session is in it. */
export function usageExport(url: string): Response {
  const parsed = ExportQuery.safeParse(Object.fromEntries(new URL(url).searchParams));
  if (!parsed.success) return Response.json({ error: { code: 'bad_export', message: parsed.error.issues[0]?.message ?? 'Check the export and try again.' } }, { status: 400 });
  const { format, ...filter } = parsed.data;
  const rows = usageRows(filter);
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    const body = JSON.stringify(rows.map((row) => ({ ...row, time: new Date(row.at).toISOString(), at: undefined })), null, 2);
    return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="codoptic-usage-${stamp}.json"`, 'cache-control': 'no-store' } });
  }
  const lines = [CSV_HEADER.join(','), ...rows.map((row) => rowCells(row).map(csvCell).join(','))];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="codoptic-usage-${stamp}.csv"`, 'cache-control': 'no-store' } });
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD.');
const ForgetBody = z.strictObject({ before: Day });

/** Deletes usage before a day. The page asks the person first; this route only does what it is told. */
export function forgetBefore(body: unknown): Response {
  const parsed = ForgetBody.safeParse(body);
  if (!parsed.success) return Response.json({ error: { code: 'bad_day', message: parsed.error.issues[0]?.message ?? 'Check the date.' } }, { status: 400 });
  const removed = forgetUsageBefore(parsed.data.before);
  // Not open means nothing was deleted; say so rather than report "0 records removed".
  if (removed === null) {
    return Response.json(
      { error: { code: 'usage_closed', message: 'The usage record is not open, so nothing was removed. Restart Codoptic and try again.' } },
      { status: 409 },
    );
  }
  return Response.json({ removed });
}

const Limits = z.strictObject({
  day: z.number().int().positive().max(1e15).optional(),
  week: z.number().int().positive().max(1e15).optional(),
  month: z.number().int().positive().max(1e15).optional(),
});
const Price = z.number().min(0).max(1_000_000);
const BudgetBody = z.strictObject({
  settings: z.strictObject({
    on: z.boolean(),
    standard: Limits,
    models: z.record(z.string().min(1).max(200), Limits).refine((value) => Object.keys(value).length <= 200, 'Keep to 200 models.'),
    agents: z.partialRecord(z.custom<AgentId>((id) => id === 'codoptic' || Boolean(asOutsideAgent(id))), Limits),
  }).optional(),
  /** A price per million tokens for one model of a provider paid by key. Null clears it. */
  price: z
    .union([
      z.strictObject({ provider: z.string().min(1).max(40), model: z.string().min(1).max(200), input: Price, output: Price }),
      z.strictObject({ provider: z.string().min(1).max(40), model: z.string().min(1).max(200), clear: z.literal(true) }),
    ])
    .optional(),
});

export function budgetsView() {
  return { settings: budgetSettings(), prices: allPrices(), uses: budgetUse() };
}

/** Saves the limits and, when sent, one price. A body with neither changes nothing. */
export function saveBudgets(body: unknown): Response {
  const parsed = BudgetBody.safeParse(body);
  if (!parsed.success) return Response.json({ error: { code: 'bad_budget', message: parsed.error.issues[0]?.message ?? 'Check the limits and try again.' } }, { status: 400 });
  const { settings, price } = parsed.data;
  if (price) {
    if ('clear' in price) setPrice(price.provider, price.model, null);
    else setPrice(price.provider, price.model, { input: price.input, output: price.output });
  }
  if (settings) {
    const next: BudgetSettings = {
      on: settings.on,
      standard: settings.standard as TokenLimits,
      models: settings.models as Record<string, TokenLimits>,
      agents: settings.agents as Partial<Record<AgentId, TokenLimits>>,
    };
    saveBudgetSettings(next);
  }
  return Response.json(budgetsView());
}
