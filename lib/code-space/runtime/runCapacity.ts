import { processShared } from '@/lib/processShared';

/**
 * How many agent runs may be active in this server process at once (audit API-6). Each project has its own
 * workspace lock, so without this a single user could start many runs across projects, each holding a
 * model connection and a tool budget. The app serves one user per launch, so the cap is process-wide.
 */
const active = processShared('runCapacity.active', () => new Set<string>());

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

/** Runs waiting for a slot after being answered, oldest first. A freed slot goes to the head of this line. */
const waiting = processShared<Array<{ runId: string; grant: () => void }>>('runCapacity.waiting', () => []);

export function releaseRunSlot(runId: string): void {
  active.delete(runId);
  while (waiting.length && active.size < maxActiveRuns()) {
    const next = waiting.shift()!;
    active.add(next.runId);
    next.grant();
  }
}

/** True when this run id holds a slot now. A subagent's id does not, and it must not give one up or take one. */
export function holdsRunSlot(runId: string): boolean {
  return active.has(runId);
}

/**
 * Takes a slot for a run, waiting for one to free when all are taken. Used by a run that gave its slot up while it
 * waited for a person and has now been answered. Resolves "aborted" if the run is stopped while it waits.
 */
export function waitForRunSlot(runId: string, signal?: AbortSignal): Promise<'acquired' | 'aborted'> {
  if (signal?.aborted) return Promise.resolve('aborted');
  if (tryReserveRunSlot(runId).ok) return Promise.resolve('acquired');
  return new Promise((resolve) => {
    const entry = {
      runId,
      grant: () => {
        signal?.removeEventListener('abort', onAbort);
        resolve('acquired');
      },
    };
    const onAbort = () => {
      const index = waiting.indexOf(entry);
      if (index >= 0) waiting.splice(index, 1);
      resolve('aborted');
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    waiting.push(entry);
  });
}

/** How many answered runs are waiting for a free slot. */
export function runsWaitingForSlot(): number {
  return waiting.length;
}

export function activeRunCount(): number {
  return active.size;
}
