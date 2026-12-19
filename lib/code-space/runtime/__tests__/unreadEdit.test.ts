// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Parity build (Claude Code, Cursor): an existing file cannot be edited before this run has read it. The edit is
// refused with the way forward, and nothing on disk changes.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-unread-edit-'));
  await writeFile(path.join(root, 'a.txt'), 'one\ntwo\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}
const run = (c: CodeAgentContext, name: string, input: Record<string, unknown>) => new ToolExecutor().execute({ id: name, name, input } as ToolCall, c);
const edit = (c: CodeAgentContext, file: string, search: string, replace: string) => run(c, 'edit_file', { edits: [{ path: file, search, replace, reason: 't' }] });

describe('editing a file this run has not read', () => {
  it('is refused, says to read it first, and leaves the file alone', async () => {
    const result = await edit(ctx(), 'a.txt', 'one', '1');
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Read a\.txt with read_file before editing it/);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
  });

  it('works once the file has been read', async () => {
    const c = ctx();
    await run(c, 'read_file', { path: 'a.txt' });
    const result = await edit(c, 'a.txt', 'one', '1');
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('1\ntwo\n');
  });

  it('a file this run already edited can be edited again without a second read', async () => {
    const c = ctx();
    await run(c, 'read_file', { path: 'a.txt' });
    await edit(c, 'a.txt', 'one', '1');
    expect((await edit(c, 'a.txt', 'two', '2')).isError).toBeFalsy();
  });

  it('does not stop a new file from being created, or a file the run created from being edited', async () => {
    const c = ctx();
    expect((await run(c, 'create_files', { files: [{ path: 'new.txt', content: 'hello\n', reason: 'new' }] })).isError).toBeFalsy();
    expect((await edit(c, 'new.txt', 'hello', 'hi')).isError).toBeFalsy();
    expect((await edit(ctx(), 'fresh.txt', '', 'made by edit\n')).isError).toBeFalsy();
  });

  it('checks every file in a multi-file edit and changes none when one is unread', async () => {
    await writeFile(path.join(root, 'b.txt'), 'bee\n');
    const c = ctx();
    await run(c, 'read_file', { path: 'a.txt' });
    const result = await run(c, 'edit_file', { edits: [{ path: 'a.txt', search: 'one', replace: '1', reason: 't' }, { path: 'b.txt', search: 'bee', replace: 'B', reason: 't' }] });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('b.txt');
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toBe('bee\n');
  });
});
