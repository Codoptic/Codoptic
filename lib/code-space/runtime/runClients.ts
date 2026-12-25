import { abortRun } from './runAbortRegistry';
import { processShared } from '@/lib/processShared';

/**
 * Which clients are watching each active run, and the lease a headless run holds.
 *
 * A browser run is never cancelled because its client left: the run keeps going and the page reattaches after a
 * reload, a network drop or a sleeping laptop. Only the Stop button ends it early. A headless client (the bench, a
 * script) cannot reattach, so a run it started gets a lease. When no client has been attached for the lease, the
 * run is cancelled, which frees its run slot. Without this a killed batch held every slot until its runs finished.
 */

/** How long a headless run waits for a client to come back before it is cancelled. */
export const HEADLESS_LEASE_MS = 60_000;

/** The lease in force: CODE_SPACE_HEADLESS_LEASE_MS (100 ms to 1 h), else the default. */
export function headlessLeaseMs(): number {
  const value = Number(process.env.CODE_SPACE_HEADLESS_LEASE_MS);
  return Number.isInteger(value) && value >= 100 && value <= 3_600_000 ? value : HEADLESS_LEASE_MS;
}

/** Request header a headless client sends to opt in to the lease. */
export const CLIENT_KIND_HEADER = 'x-codoptic-client';

export function isHeadlessClient(headerValue: string | null): boolean {
  return headerValue?.trim().toLowerCase() === 'headless';
}

interface Tracked {
  projectName: string;
  headless: boolean;
  startedAt: number;
  attached: number;
  lease: ReturnType<typeof setTimeout> | null;
}

const tracked = processShared('runClients.tracked', () => new Map<string, Tracked>());

export interface ActiveRun {
  runId: string;
  projectName: string;
  headless: boolean;
  startedAt: number;
  attachedClients: number;
}

export function trackRun(runId: string, info: { projectName: string; headless: boolean; startedAt?: number }): void {
  const existing = tracked.get(runId);
  if (existing?.lease) clearTimeout(existing.lease);
  tracked.set(runId, { projectName: info.projectName, headless: info.headless, startedAt: info.startedAt ?? Date.now(), attached: 0, lease: null });
}

export function untrackRun(runId: string): void {
  const entry = tracked.get(runId);
  if (entry?.lease) clearTimeout(entry.lease);
  tracked.delete(runId);
}

function startLease(runId: string, entry: Tracked): void {
  if (!entry.headless || entry.lease) return;
  entry.lease = setTimeout(() => {
    entry.lease = null;
    if (tracked.get(runId) !== entry || entry.attached > 0) return;
    abortRun(runId, 'client_gone');
  }, headlessLeaseMs());
  // The lease must not keep the server process alive on its own.
  entry.lease.unref?.();
}

/** A client started watching the run. Returns the function that records it stopped. Safe to call twice. */
export function attachClient(runId: string): () => void {
  const entry = tracked.get(runId);
  if (!entry) return () => {};
  entry.attached += 1;
  if (entry.lease) {
    clearTimeout(entry.lease);
    entry.lease = null;
  }
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    const current = tracked.get(runId);
    if (current !== entry) return;
    entry.attached = Math.max(0, entry.attached - 1);
    if (entry.attached === 0) startLease(runId, entry);
  };
}

export function listActiveRuns(): ActiveRun[] {
  return Array.from(tracked, ([runId, entry]) => ({
    runId,
    projectName: entry.projectName,
    headless: entry.headless,
    startedAt: entry.startedAt,
    attachedClients: entry.attached,
  }));
}

/** One line per run for the message shown when the run limit is reached: what holds the slots, and how to free one. */
export function describeActiveRuns(now: number = Date.now()): string {
  const runs = listActiveRuns();
  if (!runs.length) return '';
  const lines = runs.slice(0, 6).map((run) => {
    const minutes = Math.max(0, Math.round((now - run.startedAt) / 60_000));
    const client = run.attachedClients > 0 ? 'watched' : 'no client attached';
    return `${run.projectName} (${minutes} min, ${client}, ${run.runId})`;
  });
  return `Active: ${lines.join('; ')}. Stop one with POST /api/code-space/runs/{id}/cancel.`;
}

export function resetRunClientsForTests(): void {
  for (const entry of tracked.values()) if (entry.lease) clearTimeout(entry.lease);
  tracked.clear();
}
