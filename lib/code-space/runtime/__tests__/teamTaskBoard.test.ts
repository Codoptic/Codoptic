import { describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { todoClaimTool } from '../tools/helperTools';
import { todoWrite } from '../tools/planTools';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { ToolExecutor } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { alreadyRead } from './alreadyRead';
import { dependencyLoops } from '../team/dependencyLoops';

// The shared task list, through the real todo_write and todo_claim tools: loops are refused and named, links to items not on
// the list are kept with a note, an item that names a file is claimed with all its files or none, and a refusal says what is free.

function ctxWith(board: TodoBoard, helperId?: string): CodeAgentContext {
  return {
    root: '/projects/team-board-test', runId: 'run-board', projectId: 'proj-1', sessionId: 'sess-board', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    todoBoard: board, ...(helperId ? { helperId, isSubagent: true, background: true } : {}),
  };
}

const writeList = (board: TodoBoard, todos: unknown[]) => todoWrite(new ToolExecutor() as never, { id: 'tw', name: 'todo_write', input: { todos } }, ctxWith(board));
const claim = (board: TodoBoard, id: string, helper: string) => todoClaimTool({ id: `c-${helper}-${id}`, name: 'todo_claim', input: { id } }, ctxWith(board, helper));

describe('task list loops and links', () => {
  it('names a loop of dependencies and refuses the whole list, leaving the old list as it was', async () => {
    const board = new TodoBoard('run-board');
    board.write([{ id: 'old', text: 'the old list' }]);
    const reply = await writeList(board, [
      { id: 'A', text: 'first', dependsOn: ['B'] },
      { id: 'B', text: 'second', dependsOn: ['A'] },
    ]);
    expect(reply.isError).toBe(true);
    expect(reply.content).toContain('A -> B -> A');
    expect(board.list().map((item) => item.id)).toEqual(['old']);
  });

  it('names a self-loop too', async () => {
    const board = new TodoBoard('run-board');
    const reply = await writeList(board, [{ id: 'A', text: 'waits for itself', dependsOn: ['A'] }]);
    expect(reply.isError).toBe(true);
    expect(reply.content).toContain('A -> A');
  });

  it('accepts a link to an item that is not on the list, with a note, and the item is not ready', async () => {
    const board = new TodoBoard('run-board');
    const reply = await writeList(board, [{ id: 'A', text: 'needs the schema', dependsOn: ['Z'] }]);
    expect(reply.isError).toBeFalsy();
    expect(reply.content).toContain('A needs Z, which is not on the list.');
    expect(board.list()[0]!.dependsOn).toEqual(['Z']);
    expect(board.freeItems()).toEqual([]);
  });

  it('finds the loops among several items, each once', () => {
    expect(dependencyLoops(new Map([['A', ['B']], ['B', ['C']], ['C', ['A']], ['D', ['A']]]))).toEqual(['A -> B -> C -> A']);
    expect(dependencyLoops(new Map([['A', ['B', 'Q']], ['B', []]]))).toEqual([]);
  });
});

describe('claims', () => {
  it('lets ten helpers claim one item at once, and only one wins', () => {
    const board = new TodoBoard('run-board');
    board.write([{ id: 'only', text: 'the one item' }]);
    const results = Array.from({ length: 10 }, (_, index) => claim(board, 'only', `h${index + 1}`));
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(results.filter((result) => result.isError)).toHaveLength(9);
    expect(board.list()[0]!.owner).toBe('h1');
  });

  it('refuses an item whose file another open item holds, and names the holder and what is free', () => {
    const board = new TodoBoard('run-board');
    board.write([
      { id: 't1', text: 'change x', files: ['x.ts'] },
      { id: 't2', text: 'change x too', files: ['x.ts'] },
      { id: 't3', text: 'write the docs', files: ['docs.md'] },
    ]);
    expect(claim(board, 't1', 'h1').isError).toBeFalsy();
    const refused = claim(board, 't2', 'h2');
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('t2 names x.ts, which is held by h1 on t1.');
    expect(refused.content).toContain('Free now: t3.');
  });

  it('takes an item\'s files all together or not at all', () => {
    const board = new TodoBoard('run-board');
    board.write([
      { id: 't1', text: 'change x', files: ['x.ts'] },
      { id: 't2', text: 'change x and y', files: ['y.ts', 'x.ts'] },
    ]);
    expect(claim(board, 't1', 'h1').isError).toBeFalsy();
    expect(claim(board, 't2', 'h2').isError).toBe(true);
    // y.ts is not held by anyone: the refusal for x.ts must leave it free, so t2 is not half-claimed.
    expect(board.list().find((item) => item.id === 't2')!.owner).toBeUndefined();
  });

  it('keeps the file names an item was written with, across a rewrite that keeps the claim', () => {
    const board = new TodoBoard('run-board');
    board.write([{ id: 't1', text: 'change x', files: ['x.ts'] }]);
    expect(claim(board, 't1', 'h1').isError).toBeFalsy();
    board.write([{ id: 't1', text: 'change x, reworded', files: ['x.ts'] }]);
    expect(board.list()[0]).toMatchObject({ owner: 'h1', files: ['x.ts'] });
  });

  it('does not offer an item as free while another helper holds one of its files', () => {
    const board = new TodoBoard('run-board');
    board.write([
      { id: 'A', text: 'first', files: ['src/a.ts'] },
      { id: 'B', text: 'same file', files: ['src/a.ts'] },
      { id: 'C', text: 'same file too', files: ['src/a.ts', 'src/c.ts'] },
      { id: 'D', text: 'its own file', files: ['src/d.ts'] },
    ]);
    expect(claim(board, 'A', 'h1').isError).toBeFalsy();
    const refused = claim(board, 'B', 'h2');
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('held by');
    expect(refused.content).toContain('Free now: D.');
    expect(refused.content).not.toMatch(/Free now: .*C/);
  });
});
