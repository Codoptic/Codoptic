// Pure text for the aria-live run status region, so screen readers hear transitions (running,
// reconnecting, cancelled, ...) without the visual layout changing.

export interface RunStatusInput {
  isRunning: boolean;
  reconnecting?: { attempt: number; max: number } | null;
  reattached?: boolean;
  /** Approved, and waiting for a free run slot. */
  waitingForSlot?: boolean;
  sessionStatus?: string | null;
  steerError?: string | null;
  /** The browser reports no network. */
  offline?: boolean;
  /** No new words or steps for a while, while the run is still going. */
  takingAWhile?: boolean;
}

/** After this long with no new words or steps, the screen says the model is taking a while. */
export const SLOW_REPLY_MS = 45_000;

/** While offline the run goes on at the server, and the page picks it up again by itself when the network returns. */
export const OFFLINE_RUNNING_TEXT = 'You are offline. The task keeps running and this page reconnects when the network returns.';

export function describeRunStatus(input: RunStatusInput): string {
  if (input.steerError) return `Could not send your message: ${input.steerError}`;
  if (input.isRunning && input.offline && !input.reconnecting) return OFFLINE_RUNNING_TEXT;
  if (input.isRunning && input.reconnecting) {
    return `Connection lost. Reconnecting, attempt ${input.reconnecting.attempt} of ${input.reconnecting.max}.`;
  }
  if (input.isRunning && input.waitingForSlot) return 'Approved. Waiting for a free run slot; the task continues when one opens.';
  if (input.isRunning && input.reattached) return 'Reconnected to the running task.';
  if (input.isRunning && input.takingAWhile) return 'The model is taking a while.';
  if (input.isRunning) return 'Agent is working.';
  switch (input.sessionStatus) {
    case 'cancelled':
      return 'Run cancelled.';
    case 'interrupted':
      return 'Run was interrupted.';
    case 'blocked':
      return 'Run stopped with an error.';
    case 'needs_review':
    case 'waiting_review':
      return 'Run finished and needs your review.';
    case 'verified':
    case 'finalized':
      return 'Run complete.';
    default:
      return '';
  }
}
