import type { BudgetUse, ImportAgentTotals, ImportSourceStatus, UsageDay, UsageKind } from '@/lib/analytics/types';

/**
 * The words and sums the Analytics page shows. Pure: no DOM, so the rules (what counts as "tokens", how a week compares with the one
 * before, when a limit is near) are tested on their own.
 *
 * The headline is everything added up, cache reads included, which is what each agent records itself. Cache reads repeat the same
 * context and are often most of the total, so they are also shown on their own, as part of it.
 */

export interface Spend {
  /** Everything recorded, cache reads included. The headline figure. */
  total: number;
  /** Input not from a cache, plus output. */
  newTokens: number;
  cacheReads: number;
  replies: number;
}

export function spendOf(days: UsageDay[]): Spend {
  let tokens = 0;
  let cached = 0;
  let replies = 0;
  for (const d of days) {
    tokens += d.tokens;
    cached += d.cachedTokens;
    replies += d.replies;
  }
  return { total: tokens, newTokens: Math.max(0, tokens - cached), cacheReads: cached, replies };
}

export type EstimateWords = '' | 'partly estimated' | 'estimated';

/** What to say beside a figure of `tokens` of which `estimated` were counted from text. Nothing when none were. */
export function estimateWords(tokens: number, estimated: number | undefined): EstimateWords {
  if (!estimated || tokens <= 0) return '';
  return estimated >= tokens ? 'estimated' : 'partly estimated';
}

/** The same, for the figure that adds up these days. */
export function estimateOf(days: UsageDay[]): EstimateWords {
  let tokens = 0;
  let estimated = 0;
  for (const d of days) {
    tokens += d.tokens;
    estimated += d.estimatedTokens ?? 0;
  }
  return estimateWords(tokens, estimated);
}

/** The mark a picture puts after a token figure that holds an estimate. The words under the picture say what it means. */
export const estMark = (days: UsageDay[]): string => (estimateOf(days) ? ' (est.)' : '');

export type WeekChange = { kind: 'more' | 'less' | 'same' | 'new' | 'none'; percent: number };

/** This week is the last seven days; the week before is the seven before that. Missing days count as nothing. */
export function weekChange(days: UsageDay[]): { thisWeek: Spend; lastWeek: Spend; change: WeekChange } {
  const thisWeek = spendOf(days.slice(-7));
  const lastWeek = spendOf(days.slice(Math.max(0, days.length - 14), Math.max(0, days.length - 7)));
  const now = thisWeek.total;
  const before = lastWeek.total;
  if (now === 0 && before === 0) return { thisWeek, lastWeek, change: { kind: 'none', percent: 0 } };
  if (before === 0) return { thisWeek, lastWeek, change: { kind: 'new', percent: 0 } };
  if (now === before) return { thisWeek, lastWeek, change: { kind: 'same', percent: 0 } };
  const percent = Math.round((Math.abs(now - before) / before) * 100);
  return { thisWeek, lastWeek, change: { kind: now > before ? 'more' : 'less', percent } };
}

/** The sentence under "This week". It says the direction in words, so the colour is never the only sign. */
export function changeWords(change: WeekChange): string {
  switch (change.kind) {
    case 'more':
      return `${change.percent}% more than the week before`;
    case 'less':
      return `${change.percent}% less than the week before`;
    case 'same':
      return 'The same as the week before';
    case 'new':
      return 'Use this week; none the week before';
    default:
      return 'No use these two weeks';
  }
}

export type LimitStatus = 'room' | 'near' | 'reached';

/** A limit is near at 80% and reached at 100%. */
export function limitStatus(used: number, limit: number): { status: LimitStatus; percent: number; word: string } {
  const ratio = limit > 0 ? used / limit : 1;
  const percent = Math.floor(ratio * 100);
  if (ratio >= 1) return { status: 'reached', percent, word: 'Limit reached' };
  if (ratio >= 0.8) return { status: 'near', percent, word: 'Near limit' };
  return { status: 'room', percent, word: 'Room left' };
}

const SPAN_WORD = { day: 'Today', week: 'This week', month: 'This month' } as const;

/** When the span starts again, in words: "in 2 h 10 min", "in 25 min", or the day and time. */
export function resetWords(resetsAt: number, now: number): string {
  const ms = resetsAt - now;
  if (ms <= 0) return 'Resets now';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `Resets in ${minutes} min`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `Resets in ${h} h` : `Resets in ${h} h ${m} min`;
  }
  const when = new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(resetsAt));
  return `Resets ${when}`;
}

/** The name of one limit: the span it counts over, and the model or agent it is for. */
export function limitName(use: BudgetUse): string {
  return `${SPAN_WORD[use.span]}, ${use.of}`;
}

export function measureWords(measure: ImportSourceStatus['measure'] | ImportAgentTotals['measure'], availability?: string): string {
  if (availability === 'not_found') return 'No logs found on this Mac';
  if (measure === 'tokens') return 'Reports tokens';
  if (measure === 'estimate') return 'Tokens estimated from the text';
  if (measure === 'activity') return 'Sessions and days only: no token counts';
  return 'Not read yet';
}

/** Imported agents, together, counted the same way. */
export function importTotals(agents: ImportAgentTotals[]) {
  let total = 0;
  let newTokens = 0;
  let cacheRead = 0;
  let sessions = 0;
  let estimated = 0;
  for (const a of agents) {
    if (a.measure === 'estimate') estimated += a.tokens;
    if (a.measure !== 'tokens' && a.measure !== 'estimate') {
      sessions += a.sessions;
      continue;
    }
    total += a.tokens;
    newTokens += Math.max(0, a.tokens - a.cacheRead);
    cacheRead += a.cacheRead;
    sessions += a.sessions;
  }
  return { total, newTokens, cacheRead, sessions, ...(estimated ? { estimated } : {}) };
}

/** The kinds of use, in words. */
export const KIND_LABEL: Record<UsageKind, string> = {
  chat: 'Chat',
  helper: 'Helper',
  check: 'Checks',
  diagram: 'Diagrams',
  research: 'Research',
  search: 'Search',
  picture: 'Pictures',
  voice: 'Voice',
  other: 'Other',
  elsewhere: 'Other agents',
};
