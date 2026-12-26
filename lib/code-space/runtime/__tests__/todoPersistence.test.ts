import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TodoBoard } from '../todoBoard';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'todo-board-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('TodoBoard.forSession', () => {
  it('carries only the open items of the previous run into the next run of the same session', async () => {
    const first = await TodoBoard.forSession(root, 'session-1', 'run-1');
    expect(first.carriedOver).toBe(0);
    first.write([{ id: 'a', text: 'write code' }, { id: 'b', text: 'write tests' }, { id: 'c', text: 'update docs' }]);
    first.update('a', { done: true });
    await first.flush();

    const second = await TodoBoard.forSession(root, 'session-1', 'run-2');
    expect(second.carriedOver).toBe(2);
    expect(second.list().map((item) => item.id)).toEqual(['b', 'c']);
    expect(second.hasOpenItems()).toBe(true);

    const other = await TodoBoard.forSession(root, 'session-2', 'run-3');
    expect(other.list()).toEqual([]);
  });

  it('ignores a list older than any wait, a corrupt file and an unsafe session id', async () => {
    const old = await TodoBoard.forSession(root, 's', 'r');
    old.write([{ id: 'x', text: 'stale' }]);
    await old.flush();
    const file = projectStatePath(root, 'todos', 's.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.items[0].updatedAt = Date.now() - 101 * 24 * 60 * 60 * 1000;
    await writeFile(file, JSON.stringify(saved));
    expect((await TodoBoard.forSession(root, 's', 'r2')).carriedOver).toBe(0);

    await mkdir(projectStatePath(root, 'todos'), { recursive: true });
    await writeFile(projectStatePath(root, 'todos', 'bad.json'), '{not json');
    expect((await TodoBoard.forSession(root, 'bad', 'r3')).carriedOver).toBe(0);

    const traversal = await TodoBoard.forSession(root, '../../escape', 'r4');
    traversal.write([{ text: 'x' }]);
    await traversal.flush();
    await expect(readFile(projectStatePath(root, 'todos', '.._.._escape.json'), 'utf8')).resolves.toContain('x');
  });

  it('a board made without a session never touches disk', async () => {
    const board = new TodoBoard('run');
    board.write([{ text: 'x' }]);
    await board.flush();
    await expect(readFile(path.join(root, '.agent'), 'utf8')).rejects.toThrow();
  });
});
