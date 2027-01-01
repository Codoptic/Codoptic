import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// A line is counted only when it has text or ends in a newline that is followed by more text: a final newline is not a line.
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-read-end-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function contextFor(): CodeAgentContext {
  return {
    root, runId: 'run-read', projectId: 'p', sessionId: 's-read', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

const read = (input: Record<string, unknown>) => {
  const call: ToolCall = { id: 'read', name: 'read_file', input };
  return new ToolExecutor().execute(call, contextFor());
};

describe('read_file past the end of a file', () => {
  beforeEach(async () => {
    await writeFile(path.join(root, 'five.txt'), 'a\nb\nc\nd\ne\n', 'utf8');
  });

  it('says how many lines the file has when the start is past the last line', async () => {
    const result = await read({ path: 'five.txt', startLine: 6 });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/has 5 lines, so startLine 6 is past the end/);
    expect(result.content).not.toMatch(/6\t/);
  });

  it('refuses an inverted or far range past the end, with the same count', async () => {
    const result = await read({ path: 'five.txt', startLine: 7, endLine: 9 });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/has 5 lines/);
    expect(result.content).not.toMatch(/of 6/);
  });

  it('reads the last line without a phantom line after it', async () => {
    const result = await read({ path: 'five.txt', startLine: 5 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('(lines 5-5 of 5):');
    expect(result.content).toContain('5\te');
    expect(result.content).not.toContain('6\t');
  });

  it('clamps an end line past the last line and reports the true count', async () => {
    const result = await read({ path: 'five.txt', startLine: 4, endLine: 50 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('(lines 4-5 of 5):');
  });

  it('counts a file without a final newline by its real lines', async () => {
    await writeFile(path.join(root, 'two.txt'), 'x\ny', 'utf8');
    const result = await read({ path: 'two.txt', startLine: 3 });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/has 2 lines/);
  });

  it('reads an empty file as empty, not as a line', async () => {
    await writeFile(path.join(root, 'empty.txt'), '', 'utf8');
    const result = await read({ path: 'empty.txt' });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/empty \(0 lines\)/);
    expect(result.content).not.toMatch(/1\t/);
  });

  it('a file holding one blank line still has that one line', async () => {
    await writeFile(path.join(root, 'blank.txt'), '\n', 'utf8');
    const result = await read({ path: 'blank.txt' });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('(lines 1-1 of 1):');
  });
});
