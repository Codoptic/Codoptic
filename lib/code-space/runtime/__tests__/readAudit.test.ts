import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

let tmpDir = '';
afterEach(async () => {
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  tmpDir = '';
});

function context(root: string): CodeAgentContext {
  return {
    root,
    runId: 'run-read',
    projectId: 'proj-read',
    sessionId: 'sess-read',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

describe('large-file reads name only lines they show (audit SR-2)', () => {
  it('states the real last shown line and a continuation that does not skip lines', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'read-audit-'));
    // Long lines (a generated or minified file) push the window past the output cap.
    const line = `const value = "${'x'.repeat(3_000)}";`;
    await writeFile(path.join(tmpDir, 'generated.js'), Array.from({ length: 1_600 }, () => line).join('\n'), 'utf8');
    const call: ToolCall = { id: 'read-1', name: 'read_file', input: { path: 'generated.js' } };
    const result = await new ToolExecutor().execute(call, context(tmpDir));
    const header = /lines 1-(\d+) are shown/.exec(result.content);
    expect(header).not.toBeNull();
    const last = Number(header![1]);
    expect(result.content).toContain(`startLine ${last + 1}`);
    expect(result.content).toContain(`${last}: `);
    expect(result.content).not.toContain(`${last + 1}: const`);
  });
});

describe('listings hide credential names (audit SR-5)', () => {
  it('omits a secret file from list_files and refuses to list .git', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'read-audit-list-'));
    await writeFile(path.join(tmpDir, '.env'), 'TOKEN=x\n', 'utf8');
    await writeFile(path.join(tmpDir, 'visible.ts'), 'export {};\n', 'utf8');
    const executor = new ToolExecutor();
    const root = await executor.execute({ id: 'l1', name: 'list_files', input: { path: '.' } } as ToolCall, context(tmpDir));
    expect(root.content).toContain('visible.ts');
    expect(root.content).not.toContain('.env');
    const git = await executor.execute({ id: 'l2', name: 'list_files', input: { path: '.git' } } as ToolCall, context(tmpDir));
    expect(git.isError).toBe(true);
  });
});
