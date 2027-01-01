import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, readDesign, trashDesign } from '../../store';
import { duplicateAsVersion } from './support';
import type { DesignOp } from '../../types';
import { jobFile, readJob, writeJob, type VersionsJob } from '../job';
import { OUTAGE_WORDS, newJob, runJob, type RunDeps } from '../run';
import { startVersions, BUSY_WORDS } from '../start';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-windows-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

async function seed(title: string) {
  const made = await createDesign({ title, kind: 'screen' });
  const board = made.boards[0]!.id;
  const seeded = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'rgb(20, 20, 20)' }, children: [{ text: 'Words' }] } }],
    requestId: `seed-${made.id}`,
  });
  if (!seeded.ok) throw new Error('seed failed');
  return (await readDesign(made.id))!;
}

/** A turn that waits, so two starts can meet while a run is in progress. */
function slowDeps(gate: Promise<void>, calls: { n: number }): RunDeps {
  return {
    duplicate: (id) => duplicateAsVersion(id),
    discard: (id) => trashDesign(id),
    turn: async (copyId) => {
      calls.n += 1;
      await gate;
      const copy = (await readDesign(copyId))!;
      const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: 'rgb(1, 2, 3)' } }];
      const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `turn-${copyId}-${calls.n}` });
      return { ok: saved.ok, steps: 1 };
    },
    save: (job) => writeJob(job),
    wait: async () => undefined,
  };
}

describe('two windows start one job', () => {
  it('two starts at the same moment make one job, and the second is refused', async () => {
    const design = await seed('Two windows');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls = { n: 0 };
    const input = { designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 };
    const first = startVersions(design.id, { kind: 'start', input }, (job) => void runJob(job, slowDeps(gate, calls)));
    const second = startVersions(design.id, { kind: 'start', input }, (job) => void runJob(job, slowDeps(gate, calls)));
    const [a, b] = await Promise.all([first, second]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const refused = a.ok ? b : a;
    if (!refused.ok) {
      expect(refused.status).toBe(409);
      expect(refused.message).toBe(BUSY_WORDS);
    }
    release();
    await new Promise((r) => setTimeout(r, 50));
    while (calls.n < 2) await new Promise((r) => setTimeout(r, 10));
    expect(calls.n).toBe(2);
  });

  it('a job another live process of this Mac is making is not started again', async () => {
    const design = await seed('Other window');
    const job: VersionsJob = { ...newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), state: 'running', pid: 1 };
    await writeJob(job);
    const outcome = await startVersions(design.id, { kind: 'resume' }, () => {
      throw new Error('must not start');
    });
    expect(outcome.ok).toBe(false);
    expect((await readJob(design.id))?.state).toBe('running');
  });

  it('a job whose process is gone is taken on as stopped', async () => {
    const design = await seed('Gone window');
    const job: VersionsJob = { ...newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), state: 'running', pid: 999_999 };
    await writeJob(job);
    expect((await readJob(design.id))?.state).toBe('stopped');
    const outcome = await startVersions(design.id, { kind: 'resume' }, () => undefined);
    expect(outcome.ok).toBe(true);
    await rm(jobFile(design.id), { force: true });
  });
});

describe('a full disk and an outage do not fail the versions', () => {
  it('a full disk stops the run before any copy is made, says so, and leaves the design as it was', async () => {
    const design = await seed('Full disk');
    const before = JSON.stringify(design.boards);
    const calls = { copies: 0 };
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 3 });
    const done = await runJob(job, {
      duplicate: async (id) => {
        calls.copies += 1;
        return duplicateAsVersion(id);
      },
      discard: (id) => trashDesign(id),
      turn: async () => ({ ok: true, steps: 1 }),
      save: async () => undefined,
      checkSpace: async () => 'This Mac is low on disk space. Free some space, then press Go on. Nothing was changed.',
    });
    expect(calls.copies).toBe(0);
    expect(done.state).toBe('stopped');
    expect(done.note).toMatch(/low on disk space/);
    expect(done.versions.every((v) => v.status === 'waiting')).toBe(true);
    expect(JSON.stringify((await readDesign(design.id))!.boards)).toBe(before);
  });

  it('a disk that fills during a copy pauses the run, and no version is failed', async () => {
    const design = await seed('Copy full');
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 });
    const done = await runJob(job, {
      duplicate: async () => {
        throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
      },
      discard: async () => undefined,
      turn: async () => ({ ok: true, steps: 1 }),
      save: async () => undefined,
    });
    expect(done.state).toBe('stopped');
    expect(done.versions.some((v) => v.status === 'failed')).toBe(false);
    expect(done.note).toMatch(/low on disk space/);
  });

  it('a model that does not answer is tried again, then the versions wait: none is failed', async () => {
    const design = await seed('Outage');
    const calls = { n: 0 };
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 3 });
    const done = await runJob(job, {
      duplicate: (id) => duplicateAsVersion(id),
      discard: (id) => trashDesign(id),
      turn: async () => {
        calls.n += 1;
        return { ok: false, steps: 0, outage: true };
      },
      save: async () => undefined,
      wait: async () => undefined,
    });
    expect(done.state).toBe('stopped');
    expect(done.versions.some((v) => v.status === 'failed')).toBe(false);
    expect(done.versions[0]!.status).toBe('waiting');
    expect(done.note).toBe(OUTAGE_WORDS);
    // Each of the first version's tries plus the retries, and then the run stops: it does not go on with the other versions.
    expect(calls.n).toBe(4);
  });

  it('after an outage, Go on runs the versions that are waiting', async () => {
    const design = await seed('Outage then on');
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 });
    await runJob(job, {
      duplicate: (id) => duplicateAsVersion(id),
      discard: (id) => trashDesign(id),
      turn: async () => ({ ok: false, steps: 0, outage: true }),
      save: async () => undefined,
      wait: async () => undefined,
    });
    const again = await runJob(job, {
      duplicate: (id) => duplicateAsVersion(id),
      discard: (id) => trashDesign(id),
      turn: async (copyId) => {
        const copy = (await readDesign(copyId))!;
        const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops: [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: 'rgb(4, 5, 6)' } }], requestId: `again-${copyId}` });
        return { ok: saved.ok, steps: 1 };
      },
      save: async () => undefined,
      wait: async () => undefined,
    });
    expect(again.versions.every((v) => v.status === 'done')).toBe(true);
    expect(again.state).toBe('done');
  });
});
