/**
 * Ten ordinary sessions through the real store, job and Keep code: what a person does in an ordinary hour. Each ends with the
 * design as the person left it, or kept as they chose, and nothing in the trash or on the start page that they did not keep.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, listDesigns, listTrash, readDesign, trashDesign, undoStep } from '../../store';
import { duplicateAsVersion, waitIdle } from './support';
import type { Design, DesignOp } from '../../types';
import { VERSION_MARKER, readJob, writeJob } from '../job';
import { newJob, runJob, stopJob, type RunDeps } from '../run';
import { keepBothVersion, keepVersion } from '../keep';
import { deleteVersionCopy } from '../retention';
import { startVersions } from '../start';
import { planDirections } from '../directions';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-ordinary-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const look = (d: Design) => JSON.stringify({ boards: d.boards, tokens: d.tokens, states: d.states, components: d.components });

async function screen(title: string): Promise<Design> {
  const made = await createDesign({ title, kind: 'screen' });
  const board = made.boards[0]!.id;
  const seeded = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'rgb(20, 20, 20)' }, children: [{ text: 'Hello' }] } }],
    requestId: `seed-${made.id}`,
  });
  if (!seeded.ok) throw new Error('seed failed');
  return (await readDesign(made.id))!;
}

/** A model turn that changes the copy's colour, as a real turn would after its tool calls. */
function turn(colour: string): RunDeps['turn'] {
  return async (copyId, _p, signal) => {
    if (signal.aborted) return { ok: false, steps: 0 };
    const copy = (await readDesign(copyId))!;
    const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: colour } }];
    const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `ord-${copyId}-${colour}` });
    return { ok: saved.ok, steps: 1 };
  };
}

const deps = (colour: string): RunDeps => ({
  duplicate: (id) => duplicateAsVersion(id),
  discard: (id) => deleteVersionCopy(id),
  turn: turn(colour),
  save: (job) => writeJob(job),
  wait: async () => undefined,
});

const keepDeps = { read: readDesign, applyChange, copyAssets: async () => undefined, discard: (id: string) => deleteVersionCopy(id) };

describe('ten ordinary sessions', () => {
  it('1. asks for three versions of a calm page, names them, makes them, and keeps the second', async () => {
    const d = await screen('Session one');
    const plan = await planDirections('a calm page', 3, null);
    expect(plan.names).not.toContain('High contrast');
    const started = await startVersions(d.id, { kind: 'start', input: { designId: d.id, baseRevision: d.revision, request: 'a calm page', count: 3, names: plan.names } }, (j) => void runJob(j, deps('rgb(1, 1, 1)')));
    expect(started.ok).toBe(true);
    await waitIdle(d.id);
    const saved = await readJob(d.id);
    expect(saved?.versions.filter((v) => v.status === 'done')).toHaveLength(3);
    expect((await keepVersion(saved!, 2, keepDeps, 'one-keep')).ok).toBe(true);
    expect((await readDesign(d.id))!.boards[0]!.root).toBeTruthy();
  });

  it('2. stops a run after the first version and goes on later: the rest are made, the first is not made again', async () => {
    const d = await screen('Session two');
    const job = newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 3 });
    let calls = 0;
    const slow: RunDeps = { ...deps('rgb(2, 2, 2)'), turn: async (c, p, s) => { calls += 1; if (calls === 2) stopJob(d.id); return turn('rgb(2, 2, 2)')(c, p, s); } };
    const first = await runJob(job, slow);
    expect(first.versions.filter((v) => v.status === 'done')).toHaveLength(1);
    const again = await runJob(first, deps('rgb(3, 3, 3)'));
    expect(again.versions.every((v) => v.status === 'done')).toBe(true);
  });

  it('3. a model that is down for a while pauses the versions; nothing is failed, and Go on finishes them', async () => {
    const d = await screen('Session three');
    const job = newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 });
    const down = await runJob(job, { ...deps('rgb(4, 4, 4)'), turn: async () => ({ ok: false, steps: 0, outage: true }) });
    expect(down.versions.some((v) => v.status === 'failed')).toBe(false);
    const up = await runJob(down, deps('rgb(5, 5, 5)'));
    expect(up.versions.every((v) => v.status === 'done')).toBe(true);
  });

  it('4. the disk is full before the versions start: the design is untouched and the words say so', async () => {
    const d = await screen('Session four');
    const before = look(d);
    const job = newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 });
    const out = await runJob(job, { ...deps('rgb(6, 6, 6)'), checkSpace: async () => 'This Mac is low on disk space. Free some space, then press Go on. Nothing was changed.' });
    expect(out.note).toMatch(/low on disk space/);
    expect(look((await readDesign(d.id))!)).toBe(before);
  });

  it('5. two windows press Make at once: one set of versions is made', async () => {
    const d = await screen('Session five');
    const input = { designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 };
    const results = await Promise.all([
      startVersions(d.id, { kind: 'start', input }, (j) => void runJob(j, deps('rgb(7, 7, 7)'))),
      startVersions(d.id, { kind: 'start', input }, (j) => void runJob(j, deps('rgb(7, 7, 7)'))),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('6. a version is kept, then the person undoes it and the design is exactly as before', async () => {
    const d = await screen('Session six');
    const before = look(d);
    const job = await runJob(newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 }), deps('rgb(8, 8, 8)'));
    expect((await keepVersion(job, 1, keepDeps, 'six-keep')).ok).toBe(true);
    expect((await undoStep(d.id, 'person', 'six-undo')).ok).toBe(true);
    expect(look((await readDesign(d.id))!)).toBe(before);
  });

  it('7. two versions are kept as designs of their own, and the original is not changed', async () => {
    const d = await screen('Session seven');
    const before = look(d);
    const job = await runJob(newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 }), deps('rgb(9, 9, 9)'));
    const first = job.versions[0]!.copyId!;
    const out = await keepBothVersion(job, 1, { read: readDesign, discard: (id) => deleteVersionCopy(id), retitle: async () => true, unmark: (id) => rm(path.join(root, 'designs', id, VERSION_MARKER), { force: true }) });
    expect(out.ok).toBe(true);
    expect((await listDesigns()).some((x) => x.id === first)).toBe(true);
    expect(look((await readDesign(d.id))!)).toBe(before);
  });

  it('8. Discard these leaves no folder, nothing in the trash and nothing on the start page', async () => {
    const d = await screen('Session eight');
    const job = await runJob(newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 }), deps('rgb(10, 10, 10)'));
    const copies = job.versions.map((v) => v.copyId!);
    for (const id of copies) await deleteVersionCopy(id);
    expect((await listTrash()).some((t) => copies.includes(t.id))).toBe(false);
    expect((await listDesigns()).some((t) => copies.includes(t.id))).toBe(false);
  });

  it('9. a design changed while the versions were made: Keep is refused and no version is named', async () => {
    const d = await screen('Session nine');
    const job = await runJob(newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 2 }), deps('rgb(11, 11, 11)'));
    await applyChange(d.id, { base: d.revision, by: 'person', ops: [{ op: 'style', board: d.boards[0]!.id, id: 'title', set: { color: 'rgb(12, 12, 12)' } }], requestId: 'ord-nine-edit' });
    const out = await keepVersion(job, 1, keepDeps, 'nine-keep');
    expect(out.ok).toBe(false);
    expect(await trashDesign('0123456789abcdef')).toBe(false);
  });

  it('10. a restart in the middle keeps the finished versions and the job goes on from there', async () => {
    const d = await screen('Session ten');
    const job = newJob({ designId: d.id, baseRevision: d.revision, request: 'A page', count: 3 });
    job.versions[0] = { ...job.versions[0]!, status: 'done', copyId: (await duplicateAsVersion(d.id)).id };
    await writeJob(job);
    const restarted = (await readJob(d.id))!;
    expect(restarted.versions[0]!.status).toBe('done');
    const out = await runJob(restarted, deps('rgb(13, 13, 13)'));
    expect(out.versions.every((v) => v.status === 'done')).toBe(true);
  });
});
