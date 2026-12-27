/** Pure helpers for the Runs page: what needs the person, what to show, how to group and page it. */
import type { ScheduleView } from '@/lib/code-space/runtime/schedules/store';
import type { BoardComparison, BoardReview, BoardRun } from './runsApi';

export const PAGE = 10;
const DAY_MS = 86_400_000;

export type RunFilter = 'all' | 'needs' | 'working' | 'done' | 'failed';
export const RUN_FILTERS: Array<{ id: RunFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'done', label: 'Done' },
  { id: 'failed', label: 'Failed' },
];

export function needsYou(run: BoardRun): boolean {
  return run.approvals.length > 0 || (!run.wentOn && (run.state === 'waiting' || run.state === 'interrupted'));
}

export function isWorking(run: BoardRun): boolean {
  return !needsYou(run) && (run.state === 'working' || run.state === 'queued' || run.state === 'blocked' || Boolean(run.wake));
}

export function matchesFilter(run: BoardRun, filter: RunFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'needs':
      return needsYou(run);
    case 'working':
      return isWorking(run);
    case 'done':
      return run.state === 'done';
    case 'failed':
      return run.state === 'failed';
  }
}

/** Matches the words in the name, the request, project, model or note. An empty search matches everything. */
export function matchesQuery(run: BoardRun, query: string): boolean {
  const words = query.trim().toLowerCase();
  if (!words) return true;
  return [run.name ?? '', run.title, run.projectName, run.model ?? '', run.note ?? ''].some((text) => text.toLowerCase().includes(words));
}

/** The runs of each conversation, in the order they first appear, each group newest first. */
export function byConversation<T extends { sessionId: string; startedAt: number }>(runs: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const run of runs) groups.set(run.sessionId, [...(groups.get(run.sessionId) ?? []), run]);
  return [...groups.values()].map((group) => group.sort((a, b) => b.startedAt - a.startedAt));
}

/** How long ago, in words: just now, 12 min ago, 3 h ago, 2 days ago. */
export function ago(ms: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** The last part of a model name: "nvidia/nemotron-3.5-super-120b" shows as "nemotron-3.5-super-120b". */
export const shortModel = (model: string): string => model.split('/').filter(Boolean).pop() ?? model;

/** Work that is done, and needs no answer. */
export function isFinished(run: BoardRun): boolean {
  return !needsYou(run) && !isWorking(run);
}

export interface DayGroup<T> {
  key: string;
  label: string;
  runs: T[];
}

/** Local calendar day, so a run that ended just after midnight sits under the day the person lived it. */
export function dayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function dayLabel(ms: number, now: number): string {
  const key = dayKey(ms);
  if (key === dayKey(now)) return 'Today';
  if (key === dayKey(now - DAY_MS)) return 'Yesterday';
  return new Date(ms).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** Newest first. A run is placed by when it ended, or when it was last touched while still going. */
export function groupByDay(runs: BoardRun[], now: number): DayGroup<BoardRun>[] {
  const stamp = (run: BoardRun) => run.endedAt ?? run.updatedAt;
  const groups = new Map<string, DayGroup<BoardRun>>();
  for (const run of [...runs].sort((a, b) => stamp(b) - stamp(a))) {
    const key = dayKey(stamp(run));
    const group = groups.get(key) ?? { key, label: dayLabel(stamp(run), now), runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The first `limit` items across the groups, keeping their day headings. */
export function pageGroups<T>(groups: DayGroup<T>[], limit: number): DayGroup<T>[] {
  const out: DayGroup<T>[] = [];
  let left = limit;
  for (const group of groups) {
    if (left <= 0) break;
    const take = group.runs.slice(0, left);
    out.push({ ...group, runs: take });
    left -= take.length;
  }
  return out;
}

/** Items that need the person's decision or a look, for the count on each tab. */
export const reviewNeedsLook = (review: BoardReview): boolean => review.state === 'done' && review.findings.some((finding) => finding.ruling === 'real');
export const comparisonNeedsDecision = (comparison: BoardComparison): boolean =>
  !comparison.discarded && comparison.kept === undefined && comparison.tries.some((item) => item.state === 'done' && item.files.length > 0);
export const scheduleNeedsLook = (schedule: ScheduleView): boolean => schedule.lastResult === 'failed' || schedule.lastResult === 'missed';

/** A file count with the right word: 1 file, 2 files. */
export const fileCount = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

/** A duration in words: 45 s, 12 min, 2 h 5 min. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A count in short form: 999, 1.2k, 45k, 1.3M. */
export const count = (n: number): string => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k` : `${(n / 1_000_000).toFixed(1)}M`);

/** Time of day as en-AU reads it, for a row. The day is the heading above the row. */
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });

/** A date and time, for a row that has no day heading. */
export const when = (ms: number): string => new Date(ms).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
