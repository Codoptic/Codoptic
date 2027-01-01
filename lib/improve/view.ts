/**
 * What the person sees of an improve-by-number goal, from its loop state and its goal record: one state in plain words, the number
 * at the start and now, the gain, the last rounds, the kept changes and the working time. Pure: the route reads the two records
 * and this turns them into the view. Nothing here decides a change; it only says what the loop has decided.
 */
import type { Direction } from './keepRule';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import type { LoopState, RoundRecord } from './state';

export type ImproveViewState =
  | 'asking'
  | 'first_measure'
  | 'running'
  | 'waiting'
  | 'needs_you'
  | 'stopped'
  | 'met'
  | 'no_gain'
  | 'round_limit'
  | 'out_of_time'
  | 'stuck';

export interface ImproveRoundView {
  n: number;
  idea: string;
  /** The number read on this round's change, when it was measured: the median of the runs below. */
  number?: number;
  /** How many runs the round's number is the median of (V2 point 3). */
  runs?: number;
  /** Gain on this round compared with the best before it, in per cent (positive is better). */
  gainPct?: number;
  kept: boolean;
  /** Plain words: "Kept", "Not kept: ..." or "Lost when the server stopped". */
  outcome: string;
  reason: string;
  /** The round's run, opened from the goal's table. */
  runId?: string;
  /** The keep rule's own sentence with its figures, for a tooltip, when the reason was put in plain words. */
  figures?: string;
}

export interface ImproveView {
  state: ImproveViewState;
  /** The state in words for the person: a short line. */
  label: string;
  /** The loop's own line about what it is doing or why it stopped. */
  note: string;
  direction: Direction;
  target?: number;
  startNumber?: number;
  nowNumber?: number;
  /** How many runs the start number is the median of. */
  startRuns?: number;
  /** How many runs the now number is the median of. */
  nowRuns?: number;
  /** Gain from the start to now, in per cent (positive is better). */
  gainPct?: number;
  roundCount: number;
  keptCount: number;
  /** The last rounds, oldest first (at most 12). */
  rounds: ImproveRoundView[];
  /** Every kept change, oldest first, with its branch. */
  kept: Array<{ n: number; idea: string; gainPct?: number; branch?: string }>;
  /** The branch of the best version, when one was kept. */
  bestBranch?: string;
  running?: { round: number; idea: string };
  /** The approval a round is waiting on, shown with Approve and Decline on the card (V2_J point 0). */
  asking?: PendingToolApproval;
  /** When the next try after an outage is, in ms since the epoch. */
  retryAt?: number;
  usedMs: number;
  maxMs: number;
  /** Whether the person set a time limit. Without one the page says only how long it has run (no "of" figure). */
  limitSet: boolean;
  noGainRounds: number;
}

/**
 * The one failure that old rounds kept as their idea: no key. A run that could not work makes no round any more (loop.ts), so nothing
 * else is taken for an error: "skip the failed lookups" and "handle the error path once" are ideas.
 */
const ERROR_WORDS = /\(no API key found\)/;

/** The model's own opening sentence ("I'll make...", "Let me look..."): it says what it will do, not what it tried. */
const NARRATION_WORDS = /^(I['’]ll|I will|I['’]m|I am|I['’]ve|I have|I need|I should|I['’]d|Let me|Let['’]s|Now I|First,? I|Okay|OK)\b/i;

/** The idea a round shows: the model's idea, or the change when the idea is only the model's opening words (V2 point 4). */
function ideaWords(idea: string, files: string[]): string {
  if (ERROR_WORDS.test(idea)) return 'No idea named';
  if (!NARRATION_WORDS.test(idea.trim())) return idea;
  return files.length > 0 ? `Changed ${files.slice(0, 3).join(', ')}${files.length > 3 ? ' and more' : ''}` : 'No idea named';
}

const LABELS: Record<ImproveViewState, string> = {
  first_measure: 'Measuring the number at the start',
  asking: 'Waiting for you',
  running: 'Working on a change',
  waiting: 'Waiting for the model',
  needs_you: 'Needs you',
  stopped: 'Stopped',
  met: 'Target met',
  no_gain: 'No more gains',
  round_limit: 'Round limit reached',
  out_of_time: 'Out of time',
  stuck: 'Stuck',
};

const pct = (from: number, to: number, direction: Direction): number | undefined => {
  if (!from) return undefined;
  const gain = direction === 'lower' ? from - to : to - from;
  return Math.round((gain / Math.abs(from)) * 1000) / 10;
};

/**
 * A "Not proven better" reason in plain words: the two medians, and why no gain was shown. The keep rule's own sentence (with its
 * figures) stays on the round for a tooltip. Null for any other reason, which is shown as it is.
 */
export function plainReason(reason: string): string | null {
  const match = /^Not proven better: median ([\d.]+) against ([\d.]+), (\d+) and (\d+) runs, spread ([\d.]+)/.exec(reason);
  if (!match) return null;
  const [, now, before, trialRuns, bestRuns, spread] = match;
  const gap = Math.abs(Number(now) - Number(before));
  // Ten runs a side is the usual decision size: with that many, too few runs is not the reason.
  const enough = Number(trialRuns) >= 10 && Number(bestRuns) >= 10;
  const why = gap <= Number(spread)
    ? 'and the runs vary by more than that.'
    : enough ? 'and the gain did not hold up across the runs.' : 'and there were too few runs to be sure.';
  return `Too close to tell: ${now} against ${before}, ${why}`;
}

const plainReasonOf = (reason: string): string => plainReason(reason) ?? reason;

/** The reason without the outcome's own words at its start: "No change was made. Not measured…" reads once under "No change was made". */
function withoutOutcome(outcome: string, reason: string): string {
  return reason.startsWith(`${outcome}.`) || reason.startsWith(`${outcome}:`) ? reason.slice(outcome.length + 1).trimStart() : reason;
}

function outcomeOf(round: RoundRecord): string {
  switch (round.status) {
    case 'kept':
      return 'Kept';
    case 'discarded':
      return 'Not kept: no clear gain';
    case 'refused':
      return 'Not kept: it changed the measure';
    case 'checks_failed':
      return 'Not kept: the checks failed';
    case 'measure_failed':
      return 'Not kept: the measure failed';
    case 'no_change':
      return 'No change was made';
    case 'lost':
      return 'Lost when the server stopped';
  }
}

/** The view's state: the loop's own status, with "no gain" told apart from a stuck loop by the loop's own words. */
export function viewStateOf(state: LoopState | null, goalStatus: string): ImproveViewState {
  if (!state) return 'first_measure';
  switch (state.status) {
    case 'ready':
      return 'first_measure';
    case 'running':
      return state.start ? 'running' : 'first_measure';
    case 'paused':
      return 'waiting';
    case 'needs_you':
      return 'needs_you';
    case 'stopped':
      return 'stopped';
    case 'met':
      return 'met';
    case 'out_of_time':
      return 'out_of_time';
    case 'out_of_rounds':
      return 'round_limit';
    case 'stuck':
      return state.note.startsWith('No kept change') ? 'no_gain' : 'stuck';
    default:
      return goalStatus === 'stopped' ? 'stopped' : 'stuck';
  }
}

export function improveViewOf(state: LoopState | null, goal: { status: string; maxMs: number; usedMs: number; note?: string; improveRetryAt?: number; limitSet?: boolean }, asking: PendingToolApproval | null = null, now = Date.now()): ImproveView {
  const direction: Direction = state?.settings.direction ?? 'lower';
  const view: ImproveViewState = asking ? 'asking' : viewStateOf(state, goal.status);
  const startNumber = state?.start?.median;
  const nowNumber = state?.best?.median ?? startNumber;
  const rounds = state?.rounds ?? [];
  const keptRounds = rounds.filter((round) => round.status === 'kept');
  // A round's idea is the round number when the agent named none: the card says the round once, not twice.
  // A goal that has ended keeps its unfinished round on record, and is no longer working on it.
  const running = state?.running && ['running', 'asking', 'waiting'].includes(view) ? { round: state.running.round, idea: /^round \d+$/.test(state.running.idea) ? '' : state.running.idea } : undefined;
  // The goal's time is saved at a round's end, so the round that runs now is counted as it goes.
  // A goal that was stopped, or that waits, has no round working, whatever its saved state still names.
  const usedMs = goal.usedMs + (state?.running && goal.status === 'active' ? Math.max(0, now - state.running.startedAt) : 0);
  const note = state?.note || goal.note || '';
  return {
    state: view,
    label: LABELS[view],
    note,
    direction,
    ...(state?.settings.target !== undefined ? { target: state.settings.target } : {}),
    ...(startNumber !== undefined ? { startNumber } : {}),
    ...(nowNumber !== undefined ? { nowNumber } : {}),
    // Each number says how many runs it is the median of, so the start, now and a round are not compared as if they were alike (V2 point 3).
    ...(state?.start?.runs.length ? { startRuns: state.start.runs.length } : {}),
    ...(state?.best?.runs.length ? { nowRuns: state.best.runs.length } : {}),
    ...(startNumber !== undefined && nowNumber !== undefined && pct(startNumber, nowNumber, direction) !== undefined ? { gainPct: pct(startNumber, nowNumber, direction) } : {}),
    roundCount: rounds.length,
    keptCount: keptRounds.length,
    rounds: rounds.slice(-12).map((round) => ({
      n: round.n,
      // The Idea column is what was tried. A failure's words go under Result instead.
      idea: ideaWords(round.idea, round.files ?? []),
      ...(round.trialMedian !== undefined ? { number: round.trialMedian } : {}),
      ...(round.trialRuns?.length ? { runs: round.trialRuns.length } : {}),
      ...(round.bestMedian !== undefined && round.trialMedian !== undefined && pct(round.bestMedian, round.trialMedian, direction) !== undefined ? { gainPct: pct(round.bestMedian, round.trialMedian, direction) } : {}),
      kept: round.status === 'kept',
      outcome: outcomeOf(round),
      reason: plainReasonOf(withoutOutcome(outcomeOf(round), ERROR_WORDS.test(round.idea) ? `${round.idea}${round.reason ? ` ${round.reason}` : ''}` : round.reason)),
      ...(plainReason(round.reason) ? { figures: round.reason } : {}),
      ...(round.runId ? { runId: round.runId } : {}),
    })),
    kept: keptRounds.map((round) => ({
      n: round.n,
      idea: round.idea,
      ...(round.bestMedian !== undefined && round.trialMedian !== undefined && pct(round.bestMedian, round.trialMedian, direction) !== undefined ? { gainPct: pct(round.bestMedian, round.trialMedian, direction) } : {}),
      ...(round.branch ? { branch: round.branch } : {}),
    })),
    ...(state?.best?.branch ? { bestBranch: state.best.branch } : {}),
    ...(running ? { running } : {}),
    ...(asking ? { asking } : {}),
    ...(view === 'waiting' && goal.improveRetryAt ? { retryAt: goal.improveRetryAt } : {}),
    usedMs,
    maxMs: goal.maxMs,
    limitSet: goal.limitSet === true,
    noGainRounds: state?.settings.noGainRounds ?? 8,
  };
}
