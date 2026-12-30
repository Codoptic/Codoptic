/**
 * The scheduled occurrence a run belongs to: the time its slot was due, set by the scheduler and read by the send gate.
 * Carried by async context, so a tool call made during the run sees it without the model being told anything.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ at: number }>();

/** Runs `work` as the occurrence due at `at` (a run started by hand uses the time it started). */
export function inOccurrence<T>(at: number, work: () => T): T {
  return scope.run({ at }, work);
}

/** The occurrence the current run belongs to, or undefined when no scheduled run is in progress. */
export function currentOccurrence(): number | undefined {
  return scope.getStore()?.at;
}
