import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, duplicateDesign, listVersions, readDesign, trashDesign } from '../../store';
import type { DesignOp } from '../../types';
import { newJob, runJob, type RunDeps } from '../run';
import { keepVersion, type KeepDeps } from '../keep';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-keep-race-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A design with one screen whose title can be restyled, and a finished job with two versions. */
async function finishedJob(title: string) {
  const made = await createDesign({ title, kind: 'screen' });
  const board = made.boards[0]!.id;
  const seeded = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'rgb(20, 20, 20)' }, children: [{ text: 'Words' }] } }],
    requestId: `seed-${made.id}`,
  });
  if (!seeded.ok) throw new Error('seed failed');
  const design = (await readDesign(made.id))!;
  const deps: RunDeps = {
    duplicate: (id) => duplicateDesign(id),
    discard: (id) => trashDesign(id),
    turn: async (copyId, _prompt, signal) => {
      if (signal.aborted) return { ok: false, steps: 0 };
      const copy = (await readDesign(copyId))!;
      const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: 'rgb(200, 0, 0)' } }];
      const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `turn-${copyId}` });
      return { ok: saved.ok, steps: 1 };
    },
    save: async () => undefined,
  };
  const job = await runJob(newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), deps);
  return { design, job };
}

describe('Keep races', () => {
  it('a Keep refused because a change landed after the check leaves no named version behind', async () => {
    const { design, job } = await finishedJob('Race check');
    const board = design.boards[0]!.id;
    const keepDeps: KeepDeps = {
      read: (id) => readDesign(id),
      // A change lands between the check and the Keep, and touches the same element, so the Keep is refused.
      applyChange: async (id, req) => {
        const current = (await readDesign(id))!;
        const moved = await applyChange(id, { base: current.revision, by: 'person', ops: [{ op: 'style', board, id: 'title', set: { color: 'rgb(9, 9, 9)' } }], requestId: `moved-${Date.now()}` });
        expect(moved.ok).toBe(true);
        return applyChange(id, req);
      },
      copyAssets: async () => undefined,
      discard: (id) => trashDesign(id),
    };
    const before = (await listVersions(design.id)).length;
    const outcome = await keepVersion(job, 1, keepDeps, 'race-refused');
    expect(outcome.ok).toBe(false);
    expect((await listVersions(design.id)).some((v) => v.name.startsWith('Before keeping'))).toBe(false);
    expect((await listVersions(design.id)).length).toBe(before);
  });

  it('a Keep that goes in names the present state as a version in the same step', async () => {
    const { design, job } = await finishedJob('Race kept');
    const keepDeps: KeepDeps = {
      read: (id) => readDesign(id),
      applyChange: (id, req) => applyChange(id, req),
      copyAssets: async () => undefined,
      discard: (id) => trashDesign(id),
    };
    const outcome = await keepVersion(job, 2, keepDeps, 'race-kept');
    expect(outcome.ok).toBe(true);
    expect((await listVersions(design.id)).some((v) => v.name === `Before keeping "${job.versions[1]!.name}"`)).toBe(true);
  });
});
