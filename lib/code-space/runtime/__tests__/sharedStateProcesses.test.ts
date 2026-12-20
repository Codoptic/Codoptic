import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonlEventStore } from '../eventStore';
import { loadMission } from '../missionStore';

// QA pass 2, search F1 and F3: two servers on one state folder. Measured before the fix: 981 of 2,000 mission updates lost
// (49%) and sequence numbers [1, 2, 2, 3]. Each worker below is a separate process.

const TSX = path.resolve('node_modules/tsx/dist/cli.mjs');
const WORKER = path.resolve('lib/code-space/runtime/__fixtures__/sharedStateWorker.ts');
let root: string;
let storeDir: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'shared-root-'));
  storeDir = await mkdtemp(path.join(os.tmpdir(), 'shared-events-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(storeDir, { recursive: true, force: true });
});

function worker(id: string, count: number, startAt: number): Promise<{ failed: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX, WORKER, root, storeDir, id, String(count), String(startAt)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out) as { failed: number }) : reject(new Error(err.slice(0, 600)))));
  });
}

describe('two processes on one state folder', () => {
  it('lose no mission update and write no duplicate or missing sequence number', async () => {
    const count = 60;
    const startAt = Date.now() + 2500;
    const results = await Promise.all([worker('run-shared', count, startAt), worker('run-shared', count, startAt)]);
    expect(results).toEqual([{ failed: 0 }, { failed: 0 }]);

    const mission = await loadMission(root, 'run-shared');
    expect(mission?.budget.turnsUsed).toBe(2 * count);
    expect(mission?.budget.spendUsd).toBeCloseTo(2 * count * 0.01, 6);
    expect(mission?.seq).toBe(2 * count);

    const events = await new JsonlEventStore(storeDir).list('run-shared');
    expect(events.map((event) => event.sequence)).toEqual(Array.from({ length: 2 * count }, (_, i) => i + 1));
  }, 120_000);
});

describe('two stores in one process on one run file', () => {
  it('number the events in turn', async () => {
    const a = new JsonlEventStore(storeDir);
    const b = new JsonlEventStore(storeDir);
    for (let i = 0; i < 4; i += 1) await (i % 2 ? b : a).emit({ type: 'run.created', runId: 'two-stores', payload: { i } });
    expect((await a.list('two-stores')).map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
  });
});
