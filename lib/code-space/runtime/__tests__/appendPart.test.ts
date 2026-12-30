import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { overlapLines } from '../cutOffWrite';

// A long file is sent in parts: each later part is appended. A refused part used to send the model back to write the whole file
// again. The refusal now gives the file's length and its last lines, so only the rest is sent, and a part that repeats the end of
// the file is joined without a refusal.

const FIRST = 'line 1\nline 2\nline 3\nline 4\nline 5\n';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-append-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(readFiles: Set<string>): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-append',
    projectId: 'proj-append',
    sessionId: 'sess-append',
    autonomy: 'auto_safe_tools',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles,
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

const appendCall = (content: string) => ({ id: 'a1', name: 'create_files', input: { files: [{ path: 'long.md', content, reason: 'Next part', append: true }] } });

describe('overlapLines', () => {
  it('counts the leading lines of a part that repeat the end of the file exactly', () => {
    expect(overlapLines(FIRST, 'line 3\nline 4\nline 5\nline 6\n')).toBe(3);
  });

  it('is zero for a part that does not begin with the end of the file', () => {
    expect(overlapLines(FIRST, 'line 6\nline 7\n')).toBe(0);
  });

  it('needs at least three lines, and one that is not blank, so a stray closing brace is not taken for an overlap', () => {
    expect(overlapLines('a\n}\n', '}\nnext\n')).toBe(0);
    expect(overlapLines('x\n\n\n\n', '\n\n\nnext\n')).toBe(0);
  });
});

describe('a part appended to a file this run has not read', () => {
  it('is refused with the number of lines the file has and its last three, and says to send only the rest', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const result = await new ToolExecutor().execute(appendCall('line 6\nline 7\n'), makeContext(new Set()));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('long.md has 5 lines');
    expect(result.content).toContain('line 3\nline 4\nline 5');
    expect(result.content).toMatch(/Send only the rest/);
    expect(result.content).not.toMatch(/send its full new content/);
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(FIRST);
  });

  it('takes the rest on the next send, once the refusal has shown the end of the file', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const ctx = makeContext(new Set());
    const executor = new ToolExecutor();
    expect((await executor.execute(appendCall('line 6\nline 7\n'), ctx)).isError).toBe(true);
    const next = await executor.execute(appendCall('line 6\nline 7\n'), ctx);
    expect(next.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(`${FIRST}line 6\nline 7\n`);
  });

  it('a part that repeats the end of the file is joined without a refusal, and the repeated lines are not written twice', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const result = await new ToolExecutor().execute(appendCall('line 3\nline 4\nline 5\nline 6\nline 7\n'), makeContext(new Set()));
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(`${FIRST}line 6\nline 7\n`);
  });

  it('says which lines were left out as already there, and how to add them if the repeat was meant', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const result = await new ToolExecutor().execute(appendCall('line 3\nline 4\nline 5\nline 6\nline 7\n'), makeContext(new Set()));
    expect(result.content).toContain('3 lines');
    expect(result.content).toContain('"line 3"');
    expect(result.content).toContain('"line 5"');
    expect(result.content).toMatch(/edit_file/);
  });
});

describe('a part appended to a file the run has read', () => {
  it('a joined part starts on its own line when the file does not end its last one', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST.trimEnd(), 'utf8');
    await new ToolExecutor().execute(appendCall('line 3\nline 4\nline 5\nline 6\n'), makeContext(new Set(['long.md'])));
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(`${FIRST}line 6\n`);
  });

  it('is appended as sent, with no refusal', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const result = await new ToolExecutor().execute(appendCall('line 6\nline 7\n'), makeContext(new Set(['long.md'])));
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(`${FIRST}line 6\nline 7\n`);
  });

  it('a part that only repeats the end of the file adds nothing and is not refused', async () => {
    await writeFile(path.join(tmpDir, 'long.md'), FIRST, 'utf8');
    const result = await new ToolExecutor().execute(appendCall('line 3\nline 4\nline 5\n'), makeContext(new Set(['long.md'])));
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'long.md'), 'utf8')).toBe(FIRST);
  });
});
