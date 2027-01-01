import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readJob, writeJob, type CompareJob } from '../jobs';

// C15: a comparison's progress is kept on disk, is read again after a reload, and a job a restart left running reads as stopped.
let state: string;
const previous = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'eval-jobs-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  rmSync(state, { recursive: true, force: true });
});

const job = (patch: Partial<CompareJob>): CompareJob => ({ compareId: 'job00001', item: 'skill:x', state: 'running', runsFinished: 0, runsPlanned: 50, startedAt: 1, updatedAt: 1, ...patch });

describe('C15: a comparison job survives a reload and a restart', () => {
  it('progress written while running is read again after a reload', async () => {
    await writeJob(job({ runsFinished: 12 }));
    const again = await readJob('job00001', new Set(['job00001']));
    expect(again?.runsFinished).toBe(12);
    expect(again?.state).toBe('running');
  });

  it('a job still running with no live work reads as stopped, and keeps its finished runs', async () => {
    await writeJob(job({ compareId: 'job00002', runsFinished: 7 }));
    const after = await readJob('job00002', new Set());
    expect(after?.state).toBe('stopped');
    expect(after?.runsFinished).toBe(7);
    expect(after?.error).toMatch(/stopped before/);
  });

  it('a finished job keeps its result', async () => {
    await writeJob(job({ compareId: 'job00003', state: 'done', result: { verdict: { headline: 'Same' } } }));
    const done = await readJob('job00003', new Set());
    expect(done?.state).toBe('done');
    expect(done?.result).toEqual({ verdict: { headline: 'Same' } });
  });

  it('an unknown or unsafe id reads as nothing', async () => {
    expect(await readJob('nope', new Set())).toBeNull();
    expect(await readJob('../etc', new Set())).toBeNull();
  });
});
