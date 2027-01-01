import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, createVersion, duplicateDesign, listVersions, readDesign, trashDesign, undoStep } from '../../store';
import type { Design, DesignOp } from '../../types';
import { parseCount, DIRECTIONS } from '../directions';
import { readJob, writeJob, type VersionsJob } from '../job';
import { isRunning, newJob, runJob, stopJob, type RunDeps } from '../run';
import { keepVersion, type KeepDeps } from '../keep';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-variants-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A screen with a title, so a model turn has something to change. */
async function seed(title = 'Variants check'): Promise<Design> {
  const made = await createDesign({ title, kind: 'screen' });
  const board = made.boards[0]!.id;
  const result = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'rgb(20, 20, 20)' }, children: [{ text: 'Original words' }] } }],
    requestId: `seed-${made.id}`,
  });
  if (!result.ok) throw new Error('seed failed');
  return (await readDesign(made.id))!;
}

/** A stand-in for one model turn: it changes the copy's colour, and counts the calls. */
function fakeTurn(calls: { n: number; copies: string[] }) {
  return async (copyId: string, _prompt: string, signal: AbortSignal) => {
    calls.n += 1;
    calls.copies.push(copyId);
    if (signal.aborted) return { ok: false, steps: 0, text: 'stopped' };
    const copy = (await readDesign(copyId))!;
    const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: `rgb(${calls.n}, 0, 0)` } }];
    const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `turn-${copyId}-${calls.n}` });
    return { ok: saved.ok, steps: 2, text: saved.ok ? undefined : 'The change was refused.' };
  };
}

function depsFor(calls: { n: number; copies: string[] }, onSave?: (job: VersionsJob) => void): RunDeps {
  return {
    duplicate: async (designId) => duplicateDesign(designId),
    discard: async (copyId) => trashDesign(copyId),
    turn: fakeTurn(calls),
    save: async (job) => {
      await writeJob(job);
      onSave?.(job);
    },
  };
}

const keepDeps: KeepDeps = {
  read: (id) => readDesign(id),
  applyChange: (id, req) => applyChange(id, req),
  createVersion: (id, name, by) => createVersion(id, name, by),
  copyAssets: async () => undefined,
  discard: (copyId) => trashDesign(copyId),
};

describe('how many versions, and their directions', () => {
  it('takes two to six versions, and refuses anything else in words', () => {
    expect(parseCount(3)).toEqual({ ok: true, count: 3 });
    expect(parseCount(undefined)).toEqual({ ok: true, count: 3 });
    for (const bad of [1, 7, 2.5, '3', null]) expect(parseCount(bad).ok).toBe(false);
    expect(parseCount(7)).toEqual({ ok: false, message: 'Choose 2 to 6 versions.' });
  });

  it('gives each version its own direction, and keeps the titles distinct', () => {
    const job = newJob({ designId: '0123456789abcdef', baseRevision: 0, request: 'Make it', count: 3 });
    expect(job.versions.map((v) => v.name)).toEqual(DIRECTIONS.slice(0, 3));
    const renamed = newJob({ designId: '0123456789abcdef', baseRevision: 0, request: 'Make it', count: 2, names: ['Same', 'Same'] });
    expect(renamed.versions.map((v) => v.name)).toEqual(['Same', 'Same (2)']);
  });
});

describe('the versions run one after another, on copies', () => {
  it('makes three versions with three model turns, and leaves the original alone', async () => {
    const design = await seed('Three runs');
    const calls = { n: 0, copies: [] as string[] };
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A landing page', count: 3 });
    const done = await runJob(job, depsFor(calls));
    expect(calls.n).toBe(3);
    expect(done.state).toBe('done');
    expect(done.versions.every((v) => v.status === 'done')).toBe(true);
    for (const copyId of calls.copies) expect((await readDesign(copyId))).not.toBeNull();
    expect((await readDesign(design.id))!.revision).toBe(design.revision);
  });

  it('Stop after the first version leaves one finished version and no more model calls', async () => {
    const design = await seed('Stop check');
    const calls = { n: 0, copies: [] as string[] };
    let stopped = false;
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 3 });
    const stopAfterFirst = (j: VersionsJob) => {
      if (!stopped && j.versions[0]!.status === 'done') {
        stopped = true;
        expect(stopJob(design.id)).toBe(true);
      }
    };
    const after = await runJob(job, depsFor(calls, stopAfterFirst));
    expect(calls.n).toBe(1);
    expect(after.state).toBe('stopped');
    expect(after.versions.map((v) => v.status)).toEqual(['done', 'waiting', 'waiting']);
    expect(isRunning(design.id)).toBe(false);
  });

  it('a job that is asked to go on runs only what is not done', async () => {
    const design = await seed('Resume check');
    const calls = { n: 0, copies: [] as string[] };
    let stopped = false;
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 3 });
    await runJob(job, depsFor(calls, (j) => {
      if (!stopped && j.versions[0]!.status === 'done') {
        stopped = true;
        stopJob(design.id);
      }
    }));
    const firstCopy = job.versions[0]!.copyId;
    const resumed = await runJob(job, depsFor(calls));
    expect(calls.n).toBe(3);
    expect(resumed.versions.every((v) => v.status === 'done')).toBe(true);
    expect(resumed.versions[0]!.copyId).toBe(firstCopy);
  });

  it('a restart marks a run in progress as stopped, and keeps the finished versions', async () => {
    const design = await seed('Restart check');
    const calls = { n: 0, copies: [] as string[] };
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 });
    job.versions[0]!.status = 'done';
    job.versions[1]!.status = 'running';
    job.state = 'running';
    await writeJob(job);
    const read = await readJob(design.id);
    expect(read?.state).toBe('stopped');
    expect(read?.versions.map((v) => v.status)).toEqual(['done', 'stopped']);
  });
});

describe('Keep', () => {
  it('is refused, and says so, when the design changed after the versions were made', async () => {
    const design = await seed('Changed check');
    const calls = { n: 0, copies: [] as string[] };
    const job = await runJob(newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), depsFor(calls));
    const moved = await applyChange(design.id, { base: design.revision, by: 'person', ops: [{ op: 'style', board: design.boards[0]!.id, id: 'title', set: { color: 'rgb(9, 9, 9)' } }], requestId: 'moved' });
    expect(moved.ok).toBe(true);
    const before = JSON.stringify((await readDesign(design.id))!.boards);
    const outcome = await keepVersion(job, 1, keepDeps, 'keep-refused');
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.why).toBe('changed');
      expect(outcome.detail).toContain('Keep is refused');
    }
    expect(JSON.stringify((await readDesign(design.id))!.boards)).toBe(before);
  });

  it('replaces the design in one change, saves a version first, and one Undo gives back the original', async () => {
    const design = await seed('Keep check');
    const calls = { n: 0, copies: [] as string[] };
    const job = await runJob(newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), depsFor(calls));
    const original = JSON.stringify((await readDesign(design.id))!.boards);
    const copyBoards = JSON.stringify((await readDesign(job.versions[1]!.copyId!))!.boards);
    const kept = await keepVersion(job, 2, keepDeps, 'keep-one');
    expect(kept.ok).toBe(true);
    expect(JSON.stringify((await readDesign(design.id))!.boards)).toBe(copyBoards);
    expect((await listVersions(design.id)).some((v) => v.name === 'Before keeping "Bold type"')).toBe(true);
    const undone = await undoStep(design.id, 'person', 'undo-keep');
    expect(undone.ok).toBe(true);
    expect(JSON.stringify((await readDesign(design.id))!.boards)).toBe(original);
  });

  it('refuses a version that is not finished', async () => {
    const design = await seed('Unfinished check');
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 });
    const outcome = await keepVersion(job, 1, keepDeps, 'keep-waiting');
    expect(outcome).toEqual({ ok: false, why: 'not-done', detail: 'That version is not finished, so it cannot be kept.' });
  });
});

describe('random trials: stops, restarts and changes in any order', () => {
  it('finished versions never run again, and every job ends with all its versions done or stopped', async () => {
    let seed32 = 20270101;
    const rand = () => {
      seed32 = (seed32 * 1664525 + 1013904223) >>> 0;
      return seed32 / 2 ** 32;
    };
    const failures: string[] = [];
    for (let trial = 0; trial < 60; trial += 1) {
      const design = await seed(`Trial ${trial}`);
      const count = 2 + Math.floor(rand() * 5);
      const calls = { n: 0, copies: [] as string[] };
      const stopAt = Math.floor(rand() * (count + 1));
      let job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count });
      let doneSeen = 0;
      let stops = 0;
      for (let round = 0; round < 4; round += 1) {
        let stopped = false;
        const before = new Map(job.versions.filter((v) => v.status === 'done').map((v) => [v.n, v.copyId]));
        await runJob(job, depsFor(calls, (j) => {
          const done = j.versions.filter((v) => v.status === 'done').length;
          if (!stopped && done >= stopAt && round === 0) {
            stopped = true;
            stops += 1;
            stopJob(design.id);
          }
          doneSeen = Math.max(doneSeen, done);
        }));
        for (const [n, copyId] of before) {
          const now = job.versions.find((v) => v.n === n)!;
          if (now.status !== 'done' || now.copyId !== copyId) failures.push(`trial ${trial}: version ${n} changed after it was done`);
        }
        job = (await readJob(design.id)) ?? job;
        if (job.versions.every((v) => v.status === 'done')) break;
      }
      if (!job.versions.every((v) => v.status === 'done')) failures.push(`trial ${trial}: not all versions finished`);
      if (calls.n > count + stops) failures.push(`trial ${trial}: ${calls.n} model runs for ${count} versions`);
      if ((await readDesign(design.id))!.revision !== design.revision) failures.push(`trial ${trial}: the original changed`);
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
