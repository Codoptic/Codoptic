/**
 * How many agent runs may be active in this server process at once (audit API-6). Each project has its own
 * workspace lock, so without this a single user could start many runs across projects, each holding a
 * model connection and a tool budget. The app serves one user per launch, so the cap is process-wide.
 */
const active = new Set<string>();

export const DEFAULT_MAX_ACTIVE_RUNS = 4;

export function maxActiveRuns(): number {
  const value = Number(process.env.CODE_SPACE_MAX_ACTIVE_RUNS);
  return Number.isInteger(value) && value >= 1 && value <= 64 ? value : DEFAULT_MAX_ACTIVE_RUNS;
}

export type RunSlot = { ok: true } | { ok: false; active: number; limit: number };

/** Reserve a slot for a run. Re-reserving the same run id succeeds without taking a second slot. */
export function tryReserveRunSlot(runId: string): RunSlot {
  if (active.has(runId)) return { ok: true };
  const limit = maxActiveRuns();
  if (active.size >= limit) return { ok: false, active: active.size, limit };
  active.add(runId);
  return { ok: true };
}

export function releaseRunSlot(runId: string): void {
  active.delete(runId);
}

export function activeRunCount(): number {
  return active.size;
}
