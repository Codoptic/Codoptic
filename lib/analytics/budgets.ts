import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentId } from '@/lib/agents/outside/types';
import { processShared } from '@/lib/processShared';
import { dayOffset, flushUsage, isPaidByKey, localDay, modelsUsedSince, estimatedTokensBetween, tokensBetween, today, usageEnabled, usageStateDir } from './ledger';
import { STANDARD_LIMITS, type BudgetSettings, type BudgetUse, type TokenLimits } from './types';

/**
 * Token budgets. Off by default. A limit is checked only between two model replies of a run, never inside one, and a limit that
 * is reached ends the turn and waits until the span starts again (or until the person says to go on).
 */

export const SPANS = ['day', 'week', 'month'] as const;
export type Span = (typeof SPANS)[number];

/** A price the person entered, in US dollars per million tokens. Only for a provider paid by key. */
export interface Price { input: number; output: number }

interface BudgetFile {
  settings: BudgetSettings;
  prices: Record<string, Price>;
  /** One key per limit, span, span start and threshold, so each alert is sent once. */
  alerted: string[];
}

const EMPTY = (): BudgetFile => ({ settings: { on: false, standard: {}, models: {}, agents: {} }, prices: {}, alerted: [] });
const LIMIT_MAX = 1e15;
const file = (): string => path.join(usageStateDir(), 'budgets.json');

function cleanLimits(value: unknown): TokenLimits {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const out: TokenLimits = {};
  for (const span of SPANS) {
    const amount = source[span];
    if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= LIMIT_MAX) out[span] = Math.round(amount);
  }
  return out;
}

function cleanSettings(value: unknown): BudgetSettings {
  const source = (value && typeof value === 'object' ? value : {}) as Partial<BudgetSettings>;
  const models: Record<string, TokenLimits> = {};
  for (const [model, limits] of Object.entries(source.models ?? {})) if (model.length <= 200) models[model] = cleanLimits(limits);
  const agents: Partial<Record<AgentId, TokenLimits>> = {};
  for (const [agent, limits] of Object.entries(source.agents ?? {})) agents[agent as AgentId] = cleanLimits(limits);
  return { on: source.on === true, standard: cleanLimits(source.standard), models, agents };
}

function cleanPrices(value: unknown): Record<string, Price> {
  const out: Record<string, Price> = {};
  for (const [key, price] of Object.entries((value && typeof value === 'object' ? value : {}) as Record<string, Partial<Price>>)) {
    const input = Number(price?.input);
    const output = Number(price?.output);
    if (key.length <= 300 && Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) out[key] = { input, output };
  }
  return out;
}

// One copy for the whole process: a page saves the limits, and a run in another bundle has to see them at its next reply.
const shared = processShared('analytics.budgets', () => ({ file: null as BudgetFile | null, held: new Map<string, BudgetUse>(), passed: new Map<string, Set<string>>() }));
const { held, passed } = shared;

function load(): BudgetFile {
  if (shared.file) return shared.file;
  shared.file = EMPTY();
  if (!usageEnabled() || !existsSync(file())) return shared.file;
  try {
    const parsed = JSON.parse(readFileSync(file(), 'utf8')) as Partial<BudgetFile>;
    shared.file = {
      settings: cleanSettings(parsed.settings),
      prices: cleanPrices(parsed.prices),
      alerted: Array.isArray(parsed.alerted) ? parsed.alerted.filter((key): key is string => typeof key === 'string').slice(-500) : [],
    };
  } catch {
    // A file that cannot be read is kept under a new name, and the limits start from the off state.
    renameSync(file(), `${file()}.corrupt-${Date.now()}`);
    shared.file = EMPTY();
  }
  return shared.file;
}

function save(next: BudgetFile): void {
  shared.file = next;
  if (!usageEnabled()) return;
  mkdirSync(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  renameSync(temp, file());
}

export function budgetSettings(): BudgetSettings {
  return structuredClone(load().settings);
}

/** Saves the limits. Turning the switch on for the first time fills in the standard limits, as the brief sets them. */
export function saveBudgetSettings(next: BudgetSettings): BudgetSettings {
  const current = load();
  const settings = cleanSettings(next);
  if (settings.on && !Object.keys(settings.standard).length) settings.standard = { ...STANDARD_LIMITS };
  save({ ...current, settings });
  return structuredClone(settings);
}

export function setPrice(provider: string, model: string, price: Price | null): void {
  const current = load();
  const prices = { ...current.prices };
  const key = `${provider}/${model}`;
  if (price && isPaidByKey(provider)) prices[key] = { input: Math.max(0, price.input), output: Math.max(0, price.output) };
  else delete prices[key];
  save({ ...current, prices });
}

export function allPrices(): Record<string, Price> {
  return { ...load().prices };
}

/** The price the person entered for a model, when it is a provider paid by key. */
export function priceOf(provider: string, model: string): Price | undefined {
  if (!isPaidByKey(provider)) return undefined;
  return load().prices[`${provider}/${model}`];
}

/** The money for a reply, or undefined when no price is known. Never a guess. */
export function usdFor(provider: string, model: string, input: number, output: number): number | undefined {
  const price = priceOf(provider, model);
  if (!price) return undefined;
  return (input * price.input + output * price.output) / 1_000_000;
}

/** The calendar range of a span that contains `now`, and when it starts again. Weeks start on Monday. */
export function spanRange(span: Span, now = Date.now()): { from: string; to: string; resetsAt: number } {
  const date = new Date(now);
  const todayDay = localDay(now);
  if (span === 'day') return { from: todayDay, to: todayDay, resetsAt: new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime() };
  if (span === 'week') {
    const sinceMonday = (date.getDay() + 6) % 7;
    return {
      from: dayOffset(todayDay, -sinceMonday),
      to: todayDay,
      resetsAt: new Date(date.getFullYear(), date.getMonth(), date.getDate() - sinceMonday + 7).getTime(),
    };
  }
  return {
    from: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`,
    to: todayDay,
    resetsAt: new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime(),
  };
}

function usesFor(about: BudgetUse['about'], of: string, limits: TokenLimits, now: number): BudgetUse[] {
  const uses: BudgetUse[] = [];
  for (const span of SPANS) {
    const limit = limits[span];
    if (!limit) continue;
    const range = spanRange(span, now);
    const by = about === 'model' ? { model: of } : { agent: of as AgentId };
    const used = tokensBetween(range.from, range.to, by);
    const estimated = estimatedTokensBetween(range.from, range.to, by);
    uses.push({ of, about, span, used, ...(estimated ? { estimated } : {}), limit, resetsAt: range.resetsAt });
  }
  return uses;
}

/** Every limit that is set, with what is used of it now. Empty while the budgets are off. */
export function budgetUse(now = Date.now()): BudgetUse[] {
  const { settings } = load();
  if (!settings.on) return [];
  flushUsage();
  const since = dayOffset(today(), -364);
  const models = new Set([...Object.keys(settings.models), ...modelsUsedSince(since)]);
  const uses: BudgetUse[] = [];
  for (const model of models) uses.push(...usesFor('model', model, settings.models[model] ?? settings.standard, now));
  for (const [agent, limits] of Object.entries(settings.agents)) if (limits) uses.push(...usesFor('agent', agent, limits, now));
  return uses;
}

/** The first limit that the model or the agent has reached, or null. Checked between replies, so it reads the finished ones. */
export function overBudget({ agent, model }: { agent?: AgentId; model?: string }, now = Date.now()): BudgetUse | null {
  const { settings } = load();
  if (!settings.on) return null;
  flushUsage();
  const checks: Array<{ about: BudgetUse['about']; of: string; limits: TokenLimits }> = [];
  if (model) checks.push({ about: 'model', of: model, limits: settings.models[model] ?? settings.standard });
  if (agent && settings.agents[agent]) checks.push({ about: 'agent', of: agent, limits: settings.agents[agent] ?? {} });
  for (const check of checks) {
    const hit = usesFor(check.about, check.of, check.limits, now).find((use) => use.used >= use.limit);
    if (hit) return hit;
  }
  return null;
}

// A run that stopped on a limit waits. The next message from the person in that conversation goes on past this limit, until it resets.
const keyOf = (use: BudgetUse) => `${use.about}:${use.of}:${use.span}:${use.resetsAt}`;

export function holdForBudget(holder: string, use: BudgetUse): void {
  held.set(holder, use);
}

/** Called when the person writes again: a waiting limit is passed for this conversation, and only until it resets. */
export function goOnPastBudget(holder: string): void {
  const use = held.get(holder);
  if (!use) return;
  held.delete(holder);
  const set = passed.get(holder) ?? new Set<string>();
  set.add(keyOf(use));
  passed.set(holder, set);
}

export function isPastBudget(holder: string, use: BudgetUse): boolean {
  return passed.get(holder)?.has(keyOf(use)) ?? false;
}

export function resetBudgetHoldsForTests(): void {
  held.clear();
  passed.clear();
  shared.file = null;
}

const LEVELS = [80, 100] as const;

/**
 * One alert at 80% and one at 100% for each limit and span. Sent through lib/alerts; a failed send is logged and the mark is kept
 * so it is not sent again and again.
 */
export async function checkBudgetAlerts(now = Date.now()): Promise<number> {
  const current = load();
  if (!current.settings.on) return 0;
  const alerted = new Set(current.alerted);
  let sent = 0;
  for (const use of budgetUse(now)) {
    const ratio = use.used / use.limit;
    const fresh = LEVELS.filter((level) => ratio >= level / 100 && !alerted.has(`${keyOf(use)}:${level}`));
    if (!fresh.length) continue;
    for (const level of fresh) alerted.add(`${keyOf(use)}:${level}`);
    const level = fresh.includes(100) ? 100 : 80;
    sent++;
    save({ ...load(), alerted: [...alerted].slice(-500) });
    try {
      const { alertBudget } = await import('@/lib/alerts/service');
      await alertBudget({ level, label: use.of, span: use.span, used: use.used, estimated: use.estimated, limit: use.limit, resetsAt: use.resetsAt });
    } catch (error) {
      console.error('[budget] alert not sent', error instanceof Error ? error.message : 'failed');
    }
  }
  return sent;
}

/** Runs after the usage queued by a reply has been written, so the check reads it. */
export function scheduleBudgetCheck(): void {
  setTimeout(() => {
    checkBudgetAlerts().catch((error: unknown) => console.error('[budget] check failed', error instanceof Error ? error.message : 'failed'));
  }, 100);
}
