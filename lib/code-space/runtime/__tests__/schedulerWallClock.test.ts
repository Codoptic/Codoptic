import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GovernedWorkPackage, PersistedWorkGraph } from '../coworkingTypes';
import { ExecutionScheduler } from '../executionScheduler';
import { RunWorker } from '../runWorker';
import { JsonCodeSpaceStore } from '../serverStore';
import { WorkGraphStore } from '../workGraphStore';

// Work packages run together and take the time they need: there is no wall-clock limit and no number at once.

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-scheduler-wall-'));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('work packages', () => {
  it('all run at once, and a slow one is waited for', async () => {
    const store = new JsonCodeSpaceStore(path.join(scratch, 'store.json'));
    const scheduler = new ExecutionScheduler(store);
    const ids = Array.from({ length: 12 }, (_, i) => `pkg-${i}`);
    const graph = { runId: 'run:wall:1', packages: ids.map((id) => ({ id, role: 'explorer', task: id, readOnly: true, dependencies: [], depth: 0 })) } as unknown as PersistedWorkGraph;
    await new WorkGraphStore(store).save(graph);
    await scheduler.enqueue('run:wall:1', ids.map((id) => ({ id, status: 'ready' }) as unknown as GovernedWorkPackage));
    let atWork = 0;
    let most = 0;
    await new RunWorker(store, scheduler, new WorkGraphStore(store)).drain('run:wall:1', {
      executePackage: async () => {
        most = Math.max(most, (atWork += 1));
        await new Promise((done) => setTimeout(done, 800));
        atWork -= 1;
        return { success: true, summary: 'ok' } as never;
      },
      heartbeatMs: 1_000,
    });
    expect(most).toBe(12);
    const records = (await store.read()).scheduledWork.filter((item) => ids.includes(item.packageId));
    expect(records.map((item) => item.status)).toEqual(ids.map(() => 'completed'));
  }, 20_000);
});
