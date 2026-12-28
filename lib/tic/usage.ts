/**
 * Tic's token use: which part of Tic each reply was for, and the daily limit's state. Only counts and names of routines are
 * kept. The tag rides in the usage record's session field (not the run field, which Analytics counts as runs), so a
 * Tic chat turn does not add a run to the Analytics headline.
 */
import { usageScope } from '@/lib/analytics/scope';
import type { Routine } from './types';

/** The tags Tic's replies are recorded under. A reply with no tag is counted as other. */
export const USAGE_TAG = {
  brief: 'brief',
  checkin: 'checkin',
  chat: 'chat',
  watch: 'watch',
} as const;

export const routineTag = (routineId: string): string => `routine:${routineId}`;

/** Runs work with a tag for its model replies. A tag already set by an outer step is kept: the outer step names the work. */
export function inUsageRun<T>(tag: string, work: () => Promise<T>): Promise<T> {
  const current = usageScope.getStore();
  return usageScope.run({ ...current, sessionId: current?.sessionId ?? tag }, work);
}

/** Runs work under the given tag, whatever outer tag there is. Used where the work itself is the thing counted. */
export function asUsageRun<T>(tag: string, work: () => Promise<T>): Promise<T> {
  return usageScope.run({ ...usageScope.getStore(), sessionId: tag }, work);
}

export type LimitState = 'none' | 'ok' | 'near' | 'reached';

export interface LimitReading {
  state: LimitState;
  /** Tokens left before the limit; 0 once used is at or over it. Null with no limit. */
  remaining: number | null;
  /** How much of the limit is used, capped at 100. Null with no limit. */
  percent: number | null;
}

/** The limit's state. A limit of none is never reached. At or over the limit is always 'reached', whatever else is true. */
export function limitState(used: number, limit: number | null | undefined): LimitReading {
  if (limit === null || limit === undefined || limit <= 0) return { state: 'none', remaining: null, percent: null };
  const spent = Math.max(0, used);
  const percent = Math.min(100, Math.round((spent / limit) * 100));
  if (spent >= limit) return { state: 'reached', remaining: 0, percent };
  return { state: spent >= limit * 0.8 ? 'near' : 'ok', remaining: limit - spent, percent };
}

/** The next local midnight, when the day's count starts again, in ms. */
export function nextMidnight(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0).getTime();
}

export type UsageLineKey = 'brief' | 'checkin' | 'chat' | 'watch' | 'other' | string;

export interface UsageLine {
  /** 'brief', 'checkin', 'chat', 'watch', 'other', or 'routine:<id>' for each routine. */
  key: UsageLineKey;
  label: string;
  tokens: number;
}

/** One row per tag and per routine, in a fixed order. Every token of the range lands on exactly one row. */
export function usageLines(byTag: ReadonlyArray<{ tag: string | null; tokens: number }>, routines: readonly Routine[]): UsageLine[] {
  const totals = new Map<string, number>();
  for (const row of byTag) {
    const key = row.tag ?? 'other';
    totals.set(key, (totals.get(key) ?? 0) + row.tokens);
  }
  const lines: UsageLine[] = [
    { key: 'brief', label: 'Morning brief', tokens: totals.get(USAGE_TAG.brief) ?? 0 },
    { key: 'checkin', label: 'Check-ins', tokens: totals.get(USAGE_TAG.checkin) ?? 0 },
  ];
  const known = new Set<string>([USAGE_TAG.brief, USAGE_TAG.checkin, USAGE_TAG.chat, USAGE_TAG.watch, 'other']);
  for (const routine of routines) {
    if (routine.kind !== 'routine') continue;
    const key = routineTag(routine.id);
    known.add(key);
    lines.push({ key, label: routine.title, tokens: totals.get(key) ?? 0 });
  }
  // A routine that was removed keeps its counts for the week, so the total still adds up.
  for (const [key, tokens] of totals) {
    if (known.has(key) || !key.startsWith('routine:')) continue;
    lines.push({ key, label: 'Removed routine', tokens });
  }
  lines.push({ key: USAGE_TAG.chat, label: 'Conversations', tokens: totals.get(USAGE_TAG.chat) ?? 0 });
  lines.push({ key: USAGE_TAG.watch, label: 'Watch alerts', tokens: totals.get(USAGE_TAG.watch) ?? 0 });
  lines.push({ key: 'other', label: 'Other (learning, pictures and earlier use)', tokens: totals.get('other') ?? 0 });
  return lines;
}

export interface TicUsage {
  /** The local day these counts are for, YYYY-MM-DD. */
  day: string;
  usedToday: number;
  limit: number | null;
  reading: LimitReading;
  /** When the day's count starts again, in ms since the epoch. */
  resetsAt: number;
  /** The last seven days, today included, by routine. */
  week: UsageLine[];
  weekTotal: number;
}
