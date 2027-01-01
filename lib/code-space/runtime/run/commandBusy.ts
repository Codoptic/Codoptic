/**
 * Whether the agent's own foreground command is running in a run. A check beside the work waits for it, so the two never run at the
 * same time in a project (W1 review 5). Counted, so two commands of one run are both seen.
 */
const running = new Map<string, number>();

export function commandStarted(runId: string): void {
  running.set(runId, (running.get(runId) ?? 0) + 1);
}

export function commandEnded(runId: string): void {
  const left = (running.get(runId) ?? 0) - 1;
  if (left > 0) running.set(runId, left);
  else running.delete(runId);
}

export function commandRunning(runId: string): boolean {
  return (running.get(runId) ?? 0) > 0;
}
