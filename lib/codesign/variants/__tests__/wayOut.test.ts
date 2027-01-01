import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, duplicateDesign, listDesigns, listTrash, readDesign } from '../../store';
import type { DesignOp } from '../../types';
import { VERSION_MARKER, writeJob, readJob } from '../job';
import { newJob, runJob, type RunDeps } from '../run';
import { keepBothVersion } from '../keep';
import { deleteVersionCopy, sweepOldVersions } from '../retention';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-way-out-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;

/** A design with a finished job of two versions. Each version's copy carries the marker, as the route makes it. */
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
    duplicate: async (id) => {
      const copy = await duplicateDesign(id);
      await writeFile(path.join(root, 'designs', copy.id, VERSION_MARKER), JSON.stringify({ of: id, at: Date.now() }));
      return copy;
    },
    discard: (id) => deleteVersionCopy(id),
    turn: async (copyId, _prompt, signal) => {
      if (signal.aborted) return { ok: false, steps: 0 };
      const copy = (await readDesign(copyId))!;
      const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: `rgb(${Math.floor(Math.random() * 200)}, 0, 0)` } }];
      const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `turn-${copyId}` });
      return { ok: saved.ok, steps: 1 };
    },
    save: (job) => writeJob(job),
  };
  const job = await runJob(newJob({ designId: design.id, baseRevision: design.revision, request: 'A page', count: 2 }), deps);
  return { design, job };
}

const exists = (p: string) => stat(p).then(() => true, () => false);

describe('a way out: discard', () => {
  it('a discarded version leaves no folder, nothing in the trash list and nothing on the start page', async () => {
    const { design, job } = await finishedJob('Discard check');
    const copies = job.versions.map((v) => v.copyId!);
    for (const id of copies) expect(await exists(path.join(root, 'designs', id))).toBe(true);
    for (const id of copies) expect(await deleteVersionCopy(id)).toBe(true);
    for (const id of copies) expect(await exists(path.join(root, 'designs', id))).toBe(false);
    expect((await listTrash()).some((d) => copies.includes(d.id))).toBe(false);
    expect((await listDesigns()).some((d) => copies.includes(d.id))).toBe(false);
    expect((await readDesign(design.id))!.title).toBe('Discard check');
  });

  it('a design of the person is never deleted as a version', async () => {
    const made = await createDesign({ title: 'Not a version', kind: 'screen' });
    expect(await deleteVersionCopy(made.id)).toBe(false);
    expect(await exists(path.join(root, 'designs', made.id))).toBe(true);
  });
});

describe('Keep both', () => {
  it('keeps a version as a design of its own, with its own history, and leaves the original and the other copies out of it', async () => {
    const { design, job } = await finishedJob('Both check');
    const keptCopy = job.versions[0]!.copyId!;
    const otherCopy = job.versions[1]!.copyId!;
    const originalBoards = JSON.stringify((await readDesign(design.id))!.boards);
    const outcome = await keepBothVersion(job, 1, {
      read: (id) => readDesign(id),
      discard: (id) => deleteVersionCopy(id),
      retitle: async (copyId, title) => {
        const file = path.join(root, 'designs', copyId, 'design.json');
        const d = JSON.parse(await readFile(file, 'utf8')) as { title: string };
        d.title = title;
        await writeFile(file, JSON.stringify(d));
        return true;
      },
      unmark: (copyId) => rm(path.join(root, 'designs', copyId, VERSION_MARKER), { force: true }),
    });
    expect(outcome.ok).toBe(true);
    const listed = await listDesigns();
    const own = listed.find((d) => d.id === keptCopy);
    expect(own).toBeTruthy();
    expect(own!.title).toBe(`Both check: ${job.versions[0]!.name}`);
    expect(listed.some((d) => d.id === otherCopy)).toBe(false);
    expect(await exists(path.join(root, 'designs', otherCopy))).toBe(false);
    expect(JSON.stringify((await readDesign(design.id))!.boards)).toBe(originalBoards);
    expect(await readDesign(keptCopy)).not.toBeNull();
  });
});

describe('versions older than 30 days', () => {
  it('go by themselves, and a version made recently stays', async () => {
    const { job } = await finishedJob('Age check');
    const [oldId, newId] = job.versions.map((v) => v.copyId!);
    await writeFile(path.join(root, 'designs', oldId!, VERSION_MARKER), JSON.stringify({ of: job.designId, at: Date.now() - 31 * DAY }));
    const removed = await sweepOldVersions();
    expect(removed).toBe(1);
    expect(await exists(path.join(root, 'designs', oldId!))).toBe(false);
    expect(await exists(path.join(root, 'designs', newId!))).toBe(true);
  });

  it('stay when their age cannot be read: a marker half written, empty, or without a date', async () => {
    const { job } = await finishedJob('Unknown age');
    const copies = job.versions.map((v) => v.copyId!);
    await writeFile(path.join(root, 'designs', copies[0]!, VERSION_MARKER), '{"of":"');
    await writeFile(path.join(root, 'designs', copies[1]!, VERSION_MARKER), JSON.stringify({ of: job.designId }));
    await sweepOldVersions();
    for (const copy of copies) expect(await exists(path.join(root, 'designs', copy))).toBe(true);
  });

  it('are not removed while a job runs', async () => {
    const { job } = await finishedJob('Running check');
    const copy = job.versions[0]!.copyId!;
    await writeFile(path.join(root, 'designs', copy, VERSION_MARKER), JSON.stringify({ of: job.designId, at: Date.now() - 40 * DAY }));
    job.state = 'running';
    await writeJob(job);
    await sweepOldVersions();
    expect(await exists(path.join(root, 'designs', copy))).toBe(true);
    job.state = 'stopped';
    await writeJob(job);
    expect((await readJob(job.designId))?.state).toBe('stopped');
  });
});
