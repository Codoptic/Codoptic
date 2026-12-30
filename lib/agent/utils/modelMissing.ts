/**
 * A cheap model the gateway says is not available to this key (a 404 "model not found").
 * Helpers that would use it continue on the run's own model instead of failing. The memory lasts
 * for this process only and for a fixed time, so a model that comes back is tried again later.
 */

/** How long a missing model is avoided before it is tried again. */
export const MISSING_MODEL_TTL_MS = 30 * 60 * 1000;

const missingUntil = new Map<string, number>();
const notedRuns = new Set<string>();

export function markModelMissing(model: string, now: number = Date.now()): void {
  if (!model) return;
  missingUntil.set(model, now + MISSING_MODEL_TTL_MS);
}

export function isModelMissing(model: string, now: number = Date.now()): boolean {
  const until = missingUntil.get(model);
  if (until === undefined) return false;
  if (now >= until) {
    missingUntil.delete(model);
    return false;
  }
  return true;
}

/** True the first time it is asked for a run and model, so the run says it once. */
export function noteMissingModelOnce(runId: string, model: string): boolean {
  const key = `${runId}\u0000${model}`;
  if (notedRuns.has(key)) return false;
  notedRuns.add(key);
  return true;
}

/** Only a model-not-found answer counts; other failures keep the helper's normal handling. */
export function isModelNotFound(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  const code = (error as { code?: unknown } | null)?.code;
  return status === 404 || code === 'model_not_entitled';
}

/** Test support: forget every missing model and every noted run. */
export function forgetMissingModels(): void {
  missingUntil.clear();
  notedRuns.clear();
}
