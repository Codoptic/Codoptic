import type { LedgerEntry, Lifecycle } from './ledger';

/**
 * One issue as one line on the page: Issue, Working, Pull request, Merged, Healthy, with what it waits for and one next action.
 * Pure, so the page and the tests read the same rules.
 */
export const STAGES = ['Issue', 'Working', 'Pull request', 'Merged', 'Healthy'] as const;
export type Stage = (typeof STAGES)[number];

export type NextAction = 'open_review' | 'open_draft' | 'retry' | 'retry_fix' | 'start_fix' | 'none';

export interface DeliveryLine {
  key: string;
  issue: number;
  title: string;
  url: string;
  /** Stages done so far, in order. */
  done: Stage[];
  /** The stage it is at now, or null when it has ended and no stage is current (failed, skipped, closed). */
  current: Stage | null;
  waitingFor: string;
  action: NextAction;
  /** Set when the line needs the person: shown first. */
  needsYou: boolean;
  /** Finished items (main healthy again, closed, skipped) fold into "Earlier". */
  finished: boolean;
  /** Said in place of the stage when a stage name would mislead, such as "Main is failing" or "Watching main". */
  phase?: string;
  reason: string;
  prUrl?: string;
}

const STAGE_OF: Partial<Record<Lifecycle, { done: Stage[]; current: Stage | null; waiting: string; action: NextAction; needsYou: boolean }>> = {
  starting: { done: ['Issue'], current: 'Working', waiting: 'Starting a run', action: 'none', needsYou: false },
  working: { done: ['Issue'], current: 'Working', waiting: 'The run is changing the code and running checks', action: 'none', needsYou: false },
  ready: { done: ['Issue', 'Working'], current: 'Pull request', waiting: 'Your yes, to open the pull request', action: 'open_review', needsYou: true },
  pr_open: { done: ['Issue', 'Working'], current: 'Pull request', waiting: 'Checks and review on the pull request', action: 'none', needsYou: false },
  merged: { done: ['Issue', 'Working', 'Pull request', 'Merged'], current: 'Healthy', waiting: 'Watching the checks on main', action: 'none', needsYou: false },
  healthy: { done: ['Issue', 'Working', 'Pull request', 'Merged', 'Healthy'], current: null, waiting: 'Nothing. Main has stayed healthy.', action: 'none', needsYou: false },
  broken: { done: ['Issue', 'Working', 'Pull request', 'Merged'], current: null, waiting: 'Main is failing. A fix or revert is ready to review; nothing is merged.', action: 'none', needsYou: true },
  failed: { done: [], current: null, waiting: 'The run ended without a pull request', action: 'retry', needsYou: true },
  interrupted: { done: ['Issue'], current: null, waiting: 'The server stopped before the run finished', action: 'retry', needsYou: true },
  skipped: { done: [], current: null, waiting: 'Not started: the label was not added by someone who can change the repository', action: 'none', needsYou: false },
  closed: { done: ['Issue', 'Working'], current: null, waiting: 'The pull request was closed without merging', action: 'none', needsYou: false },
};

export function lineFor(entry: LedgerEntry): DeliveryLine {
  // A closed break: main passes again, so the item is at Healthy.
  const fallback: { done: Stage[]; current: Stage | null; waiting: string; action: NextAction; needsYou: boolean } = { done: [], current: null, waiting: entry.reason, action: 'none', needsYou: false };
  const stage = entry.kind === 'break' && entry.state === 'closed'
    ? { done: ['Issue', 'Working', 'Pull request', 'Merged'] as Stage[], current: 'Healthy' as Stage, waiting: 'Main is healthy again', action: 'none' as NextAction, needsYou: false }
    : STAGE_OF[entry.state] ?? fallback;
  // A break from someone else's commit: nothing started, and the person may start a fix from here. A failed repair of main may be tried again.
  const action: NextAction = entry.kind === 'break' && entry.culpritOurs === false && entry.state === 'broken' && !entry.fixKey
    ? 'start_fix'
    : entry.kind === 'repair' && entry.state === 'failed' ? 'retry_fix' : stage.action;
  const phase = entry.kind === 'break' && entry.state === 'broken' ? 'Main is failing'
    : entry.kind === 'break' && entry.state === 'closed' ? 'Healthy again'
    : entry.state === 'merged' ? 'Watching main'
    : entry.state === 'healthy' ? 'Healthy'
    : undefined;
  return {
    key: entry.key,
    issue: entry.issue,
    title: entry.title,
    url: entry.url,
    done: stage.done,
    current: stage.current,
    waitingFor: entry.reason || stage.waiting,
    action,
    needsYou: stage.needsYou || action === 'start_fix',
    reason: entry.reason,
    finished: entry.state === 'healthy' || entry.state === 'closed' || entry.state === 'skipped',
    ...(phase ? { phase } : {}),
    ...(entry.prUrl ? { prUrl: entry.prUrl } : {}),
  };
}

/** Needs-you lines first, then the rest by issue number, newest first. */
export function orderLines(lines: DeliveryLine[]): DeliveryLine[] {
  return [...lines].sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.issue - a.issue);
}
