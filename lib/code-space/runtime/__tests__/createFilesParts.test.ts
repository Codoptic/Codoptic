import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys7: for forty minutes the model wrote SPEC.md section by section without append, each write replacing the
// last and alternating between the same two versions, and the result only said "Applied edits to: SPEC.md". Two parts
// sent in one call were refused as a duplicate path.

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-create-parts-'));
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-parts', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), scratchFiles: new Set(),
  };
}
const write = (files: Array<{ path: string; content: string; append?: boolean }>): ToolCall => ({ id: `c-${Math.random()}`, name: 'create_files', input: { files: files.map((file) => ({ ...file, reason: 'spec' })) } });
const read = () => readFile(path.join(tmpDir, 'SPEC.md'), 'utf8');

describe('create_files writing one file in parts', () => {
  it('says when a write replaces text this run wrote, and when it brings back an earlier version', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    await executor.execute(write([{ path: 'SPEC.md', content: '# Part one\n' }]), ctx);
    const second = await executor.execute(write([{ path: 'SPEC.md', content: '## Part two\n' }]), ctx);
    expect(second.content).toMatch(/^Replaced SPEC\.md: the 11 characters this run had written to it are gone; it now holds 12\. To add a part to the end of a file instead, pass append: true\./);
    const third = await executor.execute(write([{ path: 'SPEC.md', content: '# Part one\n' }]), ctx);
    expect(third.content).toMatch(/^SPEC\.md now holds exactly what it held after an earlier write in this run/);
    const appended = await executor.execute(write([{ path: 'SPEC.md', content: '## Part two\n', append: true }]), ctx);
    expect(appended.content).not.toMatch(/Replaced|now holds exactly/);
    expect(await read()).toBe('# Part one\n## Part two\n');
  });

  it('joins several parts for one path in one call, in order', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(write([{ path: 'SPEC.md', content: '# One\n' }, { path: 'SPEC.md', content: '## Two\n' }]), ctx);
    expect(result.isError).toBeFalsy();
    expect(await read()).toBe('# One\n## Two\n');
  });
});
