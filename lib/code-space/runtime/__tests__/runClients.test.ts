import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRunAbort, registerRunAbort } from '../runAbortRegistry';
import { releaseRunSlot, tryReserveRunSlot, activeRunCount } from '../runCapacity';
import {
  attachClient,
  describeActiveRuns,
  HEADLESS_LEASE_MS,
  listActiveRuns,
  resetRunClientsForTests,
  trackRun,
  untrackRun,
} from '../runClients';

// A run keeps going when its browser disconnects (it can reattach). A headless client cannot reattach, so a run it
// started is cancelled when no client has been attached for the lease, and its run slot is freed.

describe('run client leases', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetRunClientsForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetRunClientsForTests();
  });

  it('cancels a headless run and frees its slot when its client is killed and nobody reattaches', () => {
    const runId = 'run:headless:1';
    const abort = registerRunAbort(runId);
    expect(tryReserveRunSlot(runId).ok).toBe(true);
    // What agentRuntime does when the abort lands: it ends the run and releases the slot in its finally.
    abort.signal.addEventListener('abort', () => releaseRunSlot(runId));
    trackRun(runId, { projectName: 'bench', headless: true });
    const detach = attachClient(runId);
    detach(); // the client process was killed

    vi.advanceTimersByTime(HEADLESS_LEASE_MS - 1);
    expect(abort.signal.aborted).toBe(false);
    vi.advanceTimersByTime(2);
    expect(abort.signal.aborted).toBe(true);
    expect(abort.signal.reason).toBe('client_gone');
    expect(activeRunCount()).toBe(0);
    clearRunAbort(runId);
  });

  it('keeps a headless run alive when a client reattaches inside the lease', () => {
    const runId = 'run:headless:2';
    const abort = registerRunAbort(runId);
    trackRun(runId, { projectName: 'bench', headless: true });
    attachClient(runId)();
    vi.advanceTimersByTime(HEADLESS_LEASE_MS - 1000);
    const detach = attachClient(runId);
    vi.advanceTimersByTime(HEADLESS_LEASE_MS * 3);
    expect(abort.signal.aborted).toBe(false);
    detach();
    vi.advanceTimersByTime(HEADLESS_LEASE_MS + 1);
    expect(abort.signal.aborted).toBe(true);
    clearRunAbort(runId);
  });

  it('never cancels a browser run because its client left', () => {
    const runId = 'run:browser:1';
    const abort = registerRunAbort(runId);
    trackRun(runId, { projectName: 'site', headless: false });
    attachClient(runId)();
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(abort.signal.aborted).toBe(false);
    clearRunAbort(runId);
  });

  it('does not cancel a finished run, and forgets it', () => {
    const runId = 'run:headless:3';
    const abort = registerRunAbort(runId);
    trackRun(runId, { projectName: 'bench', headless: true });
    attachClient(runId)();
    untrackRun(runId);
    vi.advanceTimersByTime(HEADLESS_LEASE_MS * 2);
    expect(abort.signal.aborted).toBe(false);
    expect(listActiveRuns()).toEqual([]);
    clearRunAbort(runId);
  });

  it('detaching twice does not take the count below zero', () => {
    trackRun('run:x', { projectName: 'p', headless: false });
    const detach = attachClient('run:x');
    attachClient('run:x');
    detach();
    detach();
    expect(listActiveRuns()[0]?.attachedClients).toBe(1);
  });

  it('lists active runs and describes them for the slot-limit message', () => {
    trackRun('run:a', { projectName: 'alpha', headless: false });
    trackRun('run:b', { projectName: 'beta', headless: true });
    attachClient('run:a');
    const text = describeActiveRuns();
    expect(text).toContain('alpha');
    expect(text).toContain('beta');
    expect(text).toMatch(/no client attached/);
    expect(listActiveRuns().map((run) => run.runId).sort()).toEqual(['run:a', 'run:b']);
  });

  it('ignores an attach for a run it does not track', () => {
    const detach = attachClient('run:unknown');
    expect(() => detach()).not.toThrow();
  });
});
