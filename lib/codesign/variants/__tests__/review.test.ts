import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fsp } from 'node:fs';
import { applyChange, createDesign, designsRoot, duplicateDesign, listDesigns, readDesign, trashDesign, undoStep } from '../../store';
import type { Design, DesignOp } from '../../types';
import { differs } from '../differs';
import { readJob, writeJob, type VersionsJob } from '../job';
import { newJob, runJob, type RunDeps } from '../run';
import { keepVersion, type KeepDeps } from '../keep';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-review-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A screen whose title uses the accent token, so a look change shows on it. */
async function seedScreen(): Promise<Design> {
  const made = await createDesign({ title: 'Review check', kind: 'screen' });
  const board = made.boards[0]!.id;
  const ops: DesignOp[] = [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'var(--colour-accent)' }, children: [{ text: 'Words' }] } }];
  const result = await applyChange(made.id, { base: made.revision, by: 'person', ops, requestId: `seed-${made.id}` });
  if (!result.ok) throw new Error('seed failed');
  return (await readDesign(made.id))!;
}

/** Makes a copy of the design, changes it with the ops, and returns a finished one-version job for it. */
async function finishedJob(design: Design, ops: DesignOp[], boardId?: string): Promise<VersionsJob> {
  const copy = await duplicateDesign(design.id);
  const saved = await applyChange(copy.id, { base: copy.revision, by: 'agent', ops, requestId: `copy-${copy.id}-${Math.random()}` });
  if (!saved.ok) throw new Error('copy change failed');
  const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'a calmer page', count: 2, boardId });
  job.versions[0] = { ...job.versions[0]!, status: 'done', copyId: copy.id };
  job.versions[1] = { ...job.versions[1]!, status: 'waiting' };
  return job;
}

const keepDeps = (over: Partial<KeepDeps> = {}): KeepDeps => ({
  read: (id) => readDesign(id),
  applyChange: (id, req) => applyChange(id, req),
  createVersion: async () => undefined,
  copyAssets: async () => undefined,
  discard: (id) => trashDesign(id),
  ...over,
});

describe('review fixes', () => {
  it('A5: a job that is live in this process stays running when the file is read', async () => {
    const design = await seedScreen();
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'x', count: 2 });
    job.state = 'running';
    job.versions[0] = { ...job.versions[0]!, status: 'running' };
    await writeJob(job);
    expect((await readJob(design.id, true))?.state).toBe('running');
    expect((await readJob(design.id, true))?.versions[0]?.status).toBe('running');
    // Not live (the process restarted): the run is stopped, as before.
    expect((await readJob(design.id, false))?.state).toBe('stopped');
  });

  it('A3: a turn that changed nothing is "same", not a finished version', async () => {
    const design = await seedScreen();
    const job = newJob({ designId: design.id, baseRevision: design.revision, request: 'a calm page', count: 2 });
    const deps: RunDeps = {
      duplicate: (id) => duplicateDesign(id),
      discard: (id) => trashDesign(id),
      turn: async () => ({ ok: true, steps: 0 }),
      save: async () => undefined,
      changed: async (designId, copyId, boardId) => {
        const [a, b] = await Promise.all([readDesign(designId), readDesign(copyId)]);
        return differs(a!, b!, boardId);
      },
    };
    await runJob(job, deps);
    expect(job.versions[0]?.status).toBe('same');
    expect(job.versions[1]?.status).toBe('same');
  });

  it('A1: keeping the whole design carries its tokens and states and replaces the originals, and one Undo restores them', async () => {
    const design = await seedScreen();
    const before = JSON.stringify({ tokens: design.tokens, states: design.states, boards: design.boards });
    const accent = design.tokens.find((t) => t.name === 'colour-accent');
    expect(accent).toBeDefined();
    const job = await finishedJob(design, [
      { op: 'token.put', token: { ...accent!, value: '#ff0000' } },
      { op: 'state.put', name: 'hover', value: 'bold' },
    ]);
    const outcome = await keepVersion(job, 1, keepDeps(), 'keep-whole-1');
    expect(outcome.ok).toBe(true);
    const kept = (await readDesign(design.id))!;
    expect(kept.tokens.find((t) => t.name === 'colour-accent')?.value).toBe('#ff0000');
    expect(kept.states.hover).toBe('bold');
    await undoStep(design.id, 'person', 'undo-whole-1');
    const back = (await readDesign(design.id))!;
    expect(JSON.stringify({ tokens: back.tokens, states: back.states, boards: back.boards })).toBe(before);
  });

  it('A1: keeping one screen gives a differing token a new name, used only by that screen', async () => {
    const design = await seedScreen();
    const accent = design.tokens.find((t) => t.name === 'colour-accent')!;
    const job = await finishedJob(design, [{ op: 'token.put', token: { ...accent, value: '#00ff00' } }], design.boards[0]!.id);
    const outcome = await keepVersion(job, 1, keepDeps(), 'keep-screen-1');
    expect(outcome.ok).toBe(true);
    const kept = (await readDesign(design.id))!;
    // The other tokens keep their original value, and the kept screen points at a new name with the new value.
    expect(kept.tokens.find((t) => t.name === 'colour-accent')?.value).toBe(accent.value);
    const renamed = kept.tokens.find((t) => t.name.startsWith('colour-accent-') && t.value === '#00ff00');
    expect(renamed).toBeDefined();
    const title = JSON.stringify(kept.boards[0]);
    expect(title).toContain(`var(--${renamed!.name})`);
  });

  it('A6: a version copy is kept off the start page', async () => {
    const design = await seedScreen();
    const copy = await duplicateDesign(design.id);
    await fsp.writeFile(path.join(designsRoot(), copy.id, 'variant-of.json'), JSON.stringify({ of: design.id, at: Date.now() }));
    const ids = (await listDesigns()).map((d) => d.id);
    expect(ids).toContain(design.id);
    expect(ids).not.toContain(copy.id);
  });
});
