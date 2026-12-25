import { processShared } from '@/lib/processShared';

const registry = processShared('runAbortRegistry.registry', () => new Map<string, AbortController>());

export function registerRunAbort(runId: string, controller = new AbortController()): AbortController {
  const existing = registry.get(runId);
  if (existing && !existing.signal.aborted) existing.abort();
  registry.set(runId, controller);
  return controller;
}

export function abortRun(runId: string, reason = 'Run cancelled.'): boolean {
  const controller = registry.get(runId);
  if (!controller) return false;
  if (!controller.signal.aborted) controller.abort(reason);
  // The entry stays until the run clears it in its own `finally`, so a stream that attaches while the run is still writing its
  // ending sees a run winding down, not one that vanished (QA2 F5). An aborted entry is not "live" to any caller that checks.
  return true;
}

/** True while a run has been told to stop but has not yet cleared its entry, so its ending may not be written. */
export function isRunWindingDown(runId: string): boolean {
  return registry.get(runId)?.signal.aborted === true;
}

export function getRunAbortSignal(runId: string): AbortSignal | undefined {
  return registry.get(runId)?.signal;
}

export function clearRunAbort(runId: string): void {
  registry.delete(runId);
}

export function composeAbortSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const controller = new AbortController();
  // The reason goes with it: a time limit (TimeoutError) ends a run differently from a stop the person asked for.
  for (const signal of signals) {
    if (!signal) continue;
    const onAbort = () => {
      if (!controller.signal.aborted) controller.abort(signal.reason);
    };
    if (signal.aborted) {
      onAbort();
      break;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return controller.signal;
}
