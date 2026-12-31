import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangeBody } from '../api';
import { applyChange, createDesign, readDesign, undoStep } from '../store';
import type { Board, DesignElement, DesignOp } from '../types';

// Selecting everything on a board with N elements and nudging it sends N style ops in one change. This measures that the real
// store takes such a change, moves it and undoes it, for 2,000 elements, and that the server's request shape accepts it.
// The root counts as an element, so 1,999 children make the 2,000 the board may hold.
const COUNT = 1999;
let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-select-all-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

function bigBoard(page: string): Board {
  const children: DesignElement[] = Array.from({ length: COUNT }, (_, i) => ({ id: `e${i}`, tag: 'p', style: {}, children: [{ text: `Line ${i}` }] }));
  return { id: 'big', name: 'Big', page, kind: 'free', x: 0, y: 0, w: 1200, h: 800, root: { id: 'root', tag: 'div', style: {}, children } };
}

describe('select all on a board with 2,000 elements', () => {
  it('adds a board of 1,500 elements, which the limit allows, without counting it twice', async () => {
    const made = await createDesign({ title: 'Count once' });
    const board = bigBoard(made.pages[0]!.id);
    board.root.children = board.root.children.slice(0, 1500);
    const added = await applyChange(made.id, { base: made.revision, by: 'person', ops: [{ op: 'board.add', board }], label: 'Added Big', requestId: 'count-once' });
    expect(added, JSON.stringify(added).slice(0, 300)).toMatchObject({ ok: true });
  });

  it('is accepted by the change route for a nudge of every element', () => {
    const ops = Array.from({ length: COUNT }, (_, i) => ({ op: 'style', board: 'big', id: `e${i}`, set: { 'margin-left': '1px' } }));
    const parsed = ChangeBody.safeParse({ base: 1, by: 'person', ops, label: 'Nudged 2000 elements', requestId: 'select-all-1' });
    expect(parsed.success).toBe(true);
    const tooMany = ChangeBody.safeParse({ base: 1, by: 'person', ops: [...ops, ...ops.slice(0, 2)], label: 'Too many', requestId: 'select-all-2' });
    expect(tooMany.success).toBe(false);
  });

  it('is selected, moved and undone in the real store in reasonable time', async () => {
    const made = await createDesign({ title: 'Select all' });
    const t0 = performance.now();
    const added = await applyChange(made.id, { base: made.revision, by: 'person', ops: [{ op: 'board.add', board: bigBoard(made.pages[0]!.id) }], label: 'Added Big', requestId: 'add-big' });
    const addMs = performance.now() - t0;
    expect(added, JSON.stringify(added).slice(0, 400)).toMatchObject({ ok: true });
    const before = (await readDesign(made.id))!;
    const ops = Array.from({ length: COUNT }, (_, i) => ({ op: 'style', board: 'big', id: `e${i}`, set: { 'margin-left': '1px' } })) as DesignOp[];

    const t1 = performance.now();
    const moved = await applyChange(made.id, { base: before.revision, by: 'person', ops, label: 'Nudged 2000 elements', requestId: 'nudge-all' });
    const moveMs = performance.now() - t1;
    expect(moved.ok).toBe(true);
    expect(((await readDesign(made.id))!.boards[0]!.root.children[COUNT - 1] as DesignElement).style['margin-left']).toBe('1px');

    const t2 = performance.now();
    const undone = await undoStep(made.id, 'person', 'undo-nudge');
    const undoMs = performance.now() - t2;
    expect(undone.ok).toBe(true);
    expect(((await readDesign(made.id))!.boards[0]!.root.children[COUNT - 1] as DesignElement).style['margin-left']).toBeUndefined();

    console.info(`[select-all 2000] add ${addMs.toFixed(0)} ms, nudge ${moveMs.toFixed(0)} ms, undo ${undoMs.toFixed(0)} ms`);
    expect(moveMs).toBeLessThan(5000);
    expect(undoMs).toBeLessThan(5000);
  }, 120_000);
});
