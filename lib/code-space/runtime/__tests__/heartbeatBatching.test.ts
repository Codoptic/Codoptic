import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GovernedWorkPackage } from '../coworkingTypes';
import { ExecutionScheduler } from '../executionScheduler';
import { JsonCodeSpaceStore } from '../serverStore';

// Heartbeats from several packages are written as one store update, not one whole-file rewrite each (audit durability F4).

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-heartbeat-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(scratch, { recursive: true, force: true });
});

describe('heartbeat batching (durability F4)', () => {
  it('writes the heartbeats of four packages once per flush interval, not once per call', async () => {
    const store = new JsonCodeSpaceStore(path.join(scratch, 'store.json'));
    const scheduler = new ExecutionScheduler(store, { maxConcurrent: 4, maxAttempts: 3, maxWallClockMs: 60_000 });
    const packages = ['a', 'b', 'c', 'd'].map((id) => ({ id: `pkg-${id}`, status: 'ready' }) as unknown as GovernedWorkPackage);
    await scheduler.enqueue('run:hb:1', packages);
    for (const pkg of packages) await scheduler.mark('run:hb:1', pkg.id, 'running', 'started');

    const update = vi.spyOn(store, 'update');
    update.mockClear();
    for (let round = 0; round < 5; round += 1) {
      for (const pkg of packages) await scheduler.heartbeat('run:hb:1', pkg.id);
    }
    await scheduler.flushHeartbeats();
    // Twenty heartbeats cost at most two writes: the first flush and the later one.
    expect(update.mock.calls.length).toBeLessThanOrEqual(2);

    const records = (await store.read()).scheduledWork.filter((item) => item.runId === 'run:hb:1');
    expect(records.every((record) => (record.heartbeatAt ?? 0) > 0)).toBe(true);
  });
});
