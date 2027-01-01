/**
 * `codoptic usage [--days N] [--json]`: the usage numbers the Analytics page shows, from the running server.
 *
 * It reads the same report as the page (GET /api/analytics/usage), so the totals match. Counts and cost only: no
 * run id, session id, key or path. When no server answers it says so and shows nothing, rather than a guess.
 */
import { EXIT } from '../code-space/cli/exec';
import { RunClient, RunCommandError } from '../code-space/cli/runClient';

export const USAGE_HELP = `Usage: codoptic usage [--days N] [--json]

Shows the token use and cost the Analytics page shows, for the last N days (default 30, up to 366).
The running Codoptic server supplies it; when none is running, nothing is shown.

  --days N    Days to cover, 1 to 366 (default 30)
  --json      Print the same numbers as JSON: totals, each day, and each model
  --base-url  The Codoptic server (default CODOPTIC_URL or http://127.0.0.1:3000); it must be this machine`;

export type UsageParse = { ok: true; days: number; json: boolean } | { ok: false; error: string } | { ok: false; help: true };

export function parseUsageArgs(argv: string[]): UsageParse {
  let days = 30;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--json') json = true;
    else if (arg === '-h' || arg === '--help') return { ok: false, help: true };
    else if (arg === '--days' || arg.startsWith('--days=')) {
      const raw = arg === '--days' ? argv[i + 1] : arg.slice('--days='.length);
      if (arg === '--days') i += 1;
      const value = Number(raw);
      if (!raw || !Number.isInteger(value) || value < 1 || value > 366) return { ok: false, error: '--days must be a whole number from 1 to 366.' };
      days = value;
    } else return { ok: false, error: `Unknown option ${arg}. Run codoptic usage --help.` };
  }
  return { ok: true, days, json };
}

interface UsageDayView {
  day: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  replies: number;
}

interface UsageView {
  totals: { tokens: number; inputTokens: number; outputTokens: number; usd: number; replies: number; estimatedShare?: number };
  days: UsageDayView[];
  models: Array<{ model: string; provider: string; tokens: number; usd: number; replies: number }>;
}

export function formatUsage(view: UsageView, days: number): string {
  const rows = view.days.filter((day) => day.tokens > 0 || day.replies > 0);
  const lines = [`Usage for the last ${days} day${days === 1 ? '' : 's'}.`, ''];
  if (rows.length === 0) lines.push('No usage was recorded in this period.');
  else {
    lines.push('Day         Tokens in    Tokens out   Replies   Cost (USD)');
    for (const day of rows) {
      lines.push(`${day.day}  ${String(day.inputTokens).padStart(10)}  ${String(day.outputTokens).padStart(12)}  ${String(day.replies).padStart(8)}  ${day.usd.toFixed(4).padStart(11)}`);
    }
  }
  const total = view.totals;
  lines.push('', `Total: ${total.inputTokens} tokens in, ${total.outputTokens} tokens out, ${total.replies} replies, $${total.usd.toFixed(4)}.`);
  if (view.models.length) {
    lines.push('', 'By model:');
    for (const model of view.models) lines.push(`  ${model.model} (${model.provider}): ${model.tokens} tokens, $${model.usd.toFixed(4)}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function runUsage(argv: string[], deps: { client: RunClient; stdout: (text: string) => void }): Promise<number> {
  const parsed = parseUsageArgs(argv);
  if (!parsed.ok) {
    if ('help' in parsed) {
      deps.stdout(`${USAGE_HELP}\n`);
      return EXIT.ok;
    }
    throw new RunCommandError(parsed.error, EXIT.usage);
  }
  const view = await deps.client.json<UsageView>(`/api/analytics/usage?days=${parsed.days}`);
  if (parsed.json) {
    deps.stdout(`${JSON.stringify({ days: view.days, totals: view.totals, models: view.models }, null, 2)}\n`);
  } else deps.stdout(formatUsage(view, parsed.days));
  return EXIT.ok;
}
