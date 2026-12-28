/** Lets the person send the command a run is waiting on to the background (Ctrl+B). */

const armed = new Map<string, AbortController>();

export function armForegroundDetach(runId: string): AbortSignal {
  clearForegroundDetach(runId);
  const controller = new AbortController();
  armed.set(runId, controller);
  return controller.signal;
}

export function requestForegroundDetach(runId: string): boolean {
  const controller = armed.get(runId);
  if (!controller || controller.signal.aborted) return false;
  controller.abort();
  return true;
}

export function clearForegroundDetach(runId: string): void {
  armed.delete(runId);
}
