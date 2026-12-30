/**
 * The scheduled occurrence a run belongs to: the time its slot was due, and the routine that owns the slot. Set by the
 * scheduler and read by the send gate and the tool limit, so a tool call made during the run sees it without the model
 * being told anything. A run that is not scheduled has neither.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ at: number; routineId?: string }>();

/** Runs `work` as the occurrence due at `at`, owned by `routineId` (a run started by hand uses the time it started). */
export function inOccurrence<T>(at: number, work: () => T, routineId?: string): T {
  return scope.run({ at, ...(routineId ? { routineId } : {}) }, work);
}

/** The occurrence the current run belongs to, or undefined when no scheduled run is in progress. */
export function currentOccurrence(): number | undefined {
  return scope.getStore()?.at;
}

/** The routine that owns the current scheduled run, or undefined. */
export function currentRoutine(): string | undefined {
  return scope.getStore()?.routineId;
}

/** The run id a watch-started run uses for its agent: a watch start is not a routine, so the agent names it by this id. */
export const watchRunId = (ticId: string): string => `watch:${ticId}`;
