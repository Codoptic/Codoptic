// Pure text for the aria-live run status region, so screen readers hear transitions (running,
// reconnecting, cancelled, ...) without the visual layout changing.

export interface RunStatusInput {
  isRunning: boolean;
  reconnecting?: { attempt: number; max: number } | null;
  sessionStatus?: string | null;
  steerError?: string | null;
}

export function describeRunStatus(input: RunStatusInput): string {
  if (input.steerError) return `Could not send your message: ${input.steerError}`;
  if (input.isRunning && input.reconnecting) {
    return `Connection lost. Reconnecting, attempt ${input.reconnecting.attempt} of ${input.reconnecting.max}.`;
  }
  if (input.isRunning) return 'Agent is working.';
  switch (input.sessionStatus) {
    case 'cancelled':
      return 'Run cancelled.';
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
