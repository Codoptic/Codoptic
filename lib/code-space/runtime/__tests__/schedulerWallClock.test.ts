import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GovernedWorkPackage, PersistedWorkGraph } from '../coworkingTypes';
import { ExecutionScheduler } from '../executionScheduler';
import { RunWorker } from '../runWorker';
import { JsonCodeSpaceStore } from '../serverStore';
import { WorkGraphStore } from '../workGraphStore';

// The scheduler's wall-clock limit is enforced: a package that never answers is marked failed at the limit, and the
// run goes on (audit tool-loop F19).

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-scheduler-wall-'));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('scheduler wall-clock limit (tool-loop F19)', () => {
  it('marks a package that never answers as failed at the limit, and the drain returns', async () => {
    const store = new JsonCodeSpaceStore(path.join(scratch, 'store.json'));
    const scheduler = new ExecutionScheduler(store, { maxConcurrent: 1, maxAttempts: 2, maxWallClockMs: 150 });
    const graph = {
      runId: 'run:wall:1',
      packages: [{ id: 'pkg-stuck', role: 'explorer', task: 'never answers', readOnly: true, dependencies: [], depth: 0 }],
    } as unknown as PersistedWorkGraph;
    await new WorkGraphStore(store).save(graph);
    await scheduler.enqueue('run:wall:1', [{ id: 'pkg-stuck', status: 'ready' } as unknown as GovernedWorkPackage]);

    const worker = new RunWorker(store, scheduler, new WorkGraphStore(store));
    const started = Date.now();
    await worker.drain('run:wall:1', { executePackage: () => new Promise(() => undefined), heartbeatMs: 1_000 });
    expect(Date.now() - started).toBeLessThan(5_000);

    const record = (await store.read()).scheduledWork.find((item) => item.packageId === 'pkg-stuck');
    expect(record?.status).toBe('failed');
    expect(record?.reason).toContain('wall-clock');
  }, 20_000);
});
