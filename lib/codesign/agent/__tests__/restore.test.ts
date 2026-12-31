import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign, readDesign } from '../../store';
import type { DesignOp } from '../../types';
import { restoreOps } from '../restore';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-restore-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

describe('restoreOps takes a repair back without an undo (the request keeps its own work)', () => {
  it('puts back a changed board, a removed board and a token, and removes an added board', async () => {
    const { design } = buildSample(app);
    const made = await createDesign({ title: 'Restore check' });
    const seed = [...design.pages.map((page) => ({ op: 'page.put', page })), ...design.tokens.map((token) => ({ op: 'token.put', token })), ...design.boards.map((board) => ({ op: 'board.add', board }))] as DesignOp[];
    const first = await applyChange(made.id, { base: made.revision, by: 'person', ops: seed, label: 'Seed', requestId: `seed-${made.id}` });
    if (!first.ok) throw new Error('setup');
    const before = (await readDesign(made.id))!;
    const extra = { ...before.boards[0]!, id: 'added01' };
    const edited = { ...before.boards[0]!, root: { ...before.boards[0]!.root, children: [] } };
    const second = await applyChange(made.id, {
      base: before.revision,
      by: 'agent',
      ops: [
        { op: 'board.remove', board: before.boards[0]!.id },
        { op: 'board.add', board: edited, index: 0 },
        { op: 'board.add', board: extra },
        { op: 'token.put', token: { name: 'colour-accent', value: '#000001', kind: 'colour' } },
        { op: 'token.put', token: { name: 'colour-new', value: '#ffffff', kind: 'colour' } },
      ],
      label: 'Changed',
      requestId: `change-${made.id}`,
    });
    expect(second.ok).toBe(true);
    const now = (await readDesign(made.id))!;
    const back = await applyChange(made.id, { base: now.revision, by: 'agent', ops: restoreOps(before, now), label: 'Restore', requestId: `back-${made.id}` });
    expect(back.ok).toBe(true);
    const after = (await readDesign(made.id))!;
    expect(after.boards.map((b) => b.id)).toEqual(before.boards.map((b) => b.id));
    expect(after.boards[0]).toEqual(before.boards[0]);
    expect(after.tokens).toEqual(before.tokens);
  });

  it('returns no operations when nothing changed', async () => {
    const { design } = buildSample(app);
    expect(restoreOps(design, design)).toEqual([]);
  });
});
