import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TodoBoard } from '../todoBoard';

let root: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'todo-shared-'));
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
});

describe('the shared task list across a restart', () => {
  it('a claim does not survive a restart: the item is open again, and the dependency is kept', async () => {
    const first = await TodoBoard.forSession(root, 'session-claims', 'run-1');
    first.write([
      { id: 'parse', text: 'write the parser' },
      { id: 'tests', text: 'write the tests', dependsOn: ['parse'] },
    ]);
    expect(first.claim('parse', 'h1').ok).toBe(true);
    await first.flush();

    const second = await TodoBoard.forSession(root, 'session-claims', 'run-2');
    const parse = second.list().find((item) => item.id === 'parse');
    const tests = second.list().find((item) => item.id === 'tests');
    expect(parse?.owner).toBeUndefined();
    expect(tests?.dependsOn).toEqual(['parse']);
    // Open again for a helper of the new run.
    expect(second.claim('parse', 'h1').ok).toBe(true);
  });

  it('a rewrite of the list keeps the claim on an item that is still there', async () => {
    const board = await TodoBoard.forSession(root, 'session-rewrite', 'run-1');
    board.write([{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }]);
    board.claim('a', 'h2');
    board.write([{ id: 'a', text: 'first, reworded' }, { id: 'c', text: 'third' }]);
    expect(board.list().find((item) => item.id === 'a')?.owner).toBe('h2');
    expect(board.list().find((item) => item.id === 'c')?.owner).toBeUndefined();
    await board.flush();
  });

  it('shows the owner and what an item waits for in the list the agent reads', () => {
    const board = new TodoBoard('run-format');
    board.write([{ id: 'x', text: 'one' }, { id: 'y', text: 'two', dependsOn: ['x'] }]);
    board.claim('x', 'h3');
    const text = board.format();
    expect(text).toContain('[owner h3]');
    expect(text).toContain('[blocked: waits for x]');
  });

  it('release gives back only the open items of the helper that ends', () => {
    const board = new TodoBoard('run-release');
    board.write([{ id: 'p', text: 'p' }, { id: 'q', text: 'q' }, { id: 'r', text: 'r' }]);
    board.claim('p', 'h1');
    board.claim('q', 'h1');
    board.claim('r', 'h2');
    board.update('q', { done: true });
    expect(board.release('h1')).toEqual(['p']);
    expect(board.list().find((item) => item.id === 'q')?.owner).toBe('h1');
    expect(board.list().find((item) => item.id === 'r')?.owner).toBe('h2');
  });

  it('two claims of one item at once: the second is refused with the holder named', () => {
    const board = new TodoBoard('run-race');
    board.write([{ id: 'only', text: 'the one item' }]);
    const first = board.claim('only', 'h1');
    const second = board.claim('only', 'h2');
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: 'only is claimed by h1. Nothing else is free now.' });
  });
});
