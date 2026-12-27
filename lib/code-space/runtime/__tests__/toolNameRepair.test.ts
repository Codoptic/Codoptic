import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { resolveToolAlias, ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-name-repair-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

function call(name: string, input: Record<string, unknown>): ToolCall {
  return { id: `${name}-1`, name, input };
}

describe('ToolExecutor tool-name repair', () => {
  it.each(['functions.read_file', 'functions:read_file', 'read_file:0', 'functions.read_file:0', 'Read_File', 'READ_FILE:0', 'Functions.Read_File'])('runs %s on the first try', async (name) => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const marker = 42;\n', 'utf8');
    const executor = new ToolExecutor();
    const result = await executor.execute(call(name, { path: 'a.ts' }), makeContext([]));
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('marker = 42');
  });

  it('still refuses an unknown name and names the closest real tool', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const marker = 42;\n', 'utf8');
    const executor = new ToolExecutor();
    const result = await executor.execute(call('functions.read_flie', { path: 'a.ts' }), makeContext([]));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Did you mean read_file?');
    expect(result.content).not.toContain('marker = 42');
  });

  it('still refuses a made-up name with no close match', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute(call('functions.frobnicate_everything', {}), makeContext([]));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Unknown tool "functions.frobnicate_everything"');
  });

  it('a wrong name with no single real tool behind it is refused and names the closest one', async () => {
    const result = await new ToolExecutor().execute(call('Read_Flie', { path: 'a.ts' }), makeContext([]));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Did you mean read_file?');
  });

  it('decides permission on the real name: a wrong-cased shell call gets the same answer as the right name', async () => {
    const context = (events: AgentSSEEvent[]) => ({ ...makeContext(events), autonomy: 'suggest_only' as const });
    const right = await new ToolExecutor().execute(call('run_command', { command: 'touch made.txt' }), context([]));
    const wrong = await new ToolExecutor().execute(call('Run_Command', { command: 'touch made.txt' }), context([]));
    expect(right.refused).toBeDefined();
    expect(wrong.refused).toBe(right.refused);
    expect(wrong.content).toContain('run_command');
  });
});

describe('resolveToolAlias', () => {
  it('finds the one known tool after the prefix, suffix and case are taken off', () => {
    expect(resolveToolAlias('functions.Read_File:0', ['read_file', 'edit_file'])).toBe('read_file');
  });

  it('gives no answer when two known tools differ only in case, so the choice is not made for the model', () => {
    expect(resolveToolAlias('Read_File', ['read_file', 'Read_File'])).toBeNull();
  });

  it('gives no answer for a name with nothing behind it', () => {
    expect(resolveToolAlias('functions.frobnicate', ['read_file'])).toBeNull();
  });
});
