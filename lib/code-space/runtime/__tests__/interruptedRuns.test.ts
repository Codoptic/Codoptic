import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INTERRUPTED_RUN_MESSAGE, JsonCodeSpaceStore, markInterruptedRuns, type CodeSpaceServerData } from '../serverStore';

// Long-horizon audit, group A: a run whose server stopped can never finish. On boot it is marked failed with the
// reason, so the UI does not show it running forever (F1 pattern, F13).

type Run = CodeSpaceServerData['runs'][number];

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'runs-boot-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function run(id: string, status: string, createdAt: number): Run {
  return { id, sessionId: 's', projectId: 'p', status, mode: 'code', autonomy: 'approval_required', prompt: 'x', createdAt, updatedAt: createdAt } as unknown as Run;
}

function byId(runs: Run[], id: string): Run {
  const found = runs.find((item) => item.id === id);
  if (!found) throw new Error(`missing run ${id}`);
  return found;
}

describe('runs left open by a stopped server', () => {
  it('marks runs created before this process started as failed, with the reason, and leaves the rest alone', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'store.json'));
    await store.update((data) => {
      data.runs.push(run('old-running', 'running', 500), run('old-queued', 'queued', 600), run('old-done', 'completed', 700), run('new-running', 'running', 1_000_500));
    });
    const count = await markInterruptedRuns(store, 1_000_000);
    expect(count).toBe(2);
    const runs = (await store.read()).runs;
    expect(byId(runs, 'old-running').status).toBe('failed');
    expect(byId(runs, 'old-running').error).toBe(INTERRUPTED_RUN_MESSAGE);
    expect(byId(runs, 'old-queued').status).toBe('failed');
    expect(byId(runs, 'old-done').status).toBe('completed');
    expect(byId(runs, 'new-running').status).toBe('running');
  });

  it('is a no-op on a store with nothing open', async () => {
    const store = new JsonCodeSpaceStore(path.join(dir, 'empty.json'));
    expect(await markInterruptedRuns(store, 1_000_000)).toBe(0);
  });
});
