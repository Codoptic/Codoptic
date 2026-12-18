import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { PLAN_MODE_TOOL_SPECS } from '../planAgentLoop';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-mode-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function ctxFor(mode: 'ask' | 'plan' | 'code'): CodeAgentContext {
  return {
    root: dir, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', permissionMode: mode,
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}
const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-1`, name, input });

describe('read-only modes are enforced by the executor, not only by the tool list', () => {
  it.each(['plan', 'ask'] as const)('refuses edit_file, create_files and run_command in %s mode even with full autonomy', async (mode) => {
    await writeFile(path.join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    const executor = new ToolExecutor();
    const edit = await executor.execute(call('edit_file', { edits: [{ path: 'a.ts', search: 'a = 1', replace: 'a = 2', reason: 'x' }] }), ctxFor(mode));
    const create = await executor.execute(call('create_files', { files: [{ path: 'b.ts', content: 'x' }] }), ctxFor(mode));
    const run = await executor.execute(call('run_command', { command: 'ls', args: [], reason: 'x' }), ctxFor(mode));
    for (const result of [edit, create, run]) {
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/not available in (Plan|Ask) mode/);
    }
    expect(await readFile(path.join(dir, 'a.ts'), 'utf8')).toContain('a = 1');
  });

  it('does not let the model leave plan mode itself', async () => {
    const ctx = ctxFor('plan');
    const result = await new ToolExecutor().execute(call('exit_plan_mode', {}), ctx);
    expect(result.isError).toBe(true);
    expect(ctx.permissionMode).toBe('plan');
    expect(PLAN_MODE_TOOL_SPECS.map((spec) => spec.name)).not.toContain('exit_plan_mode');
  });

  it('still allows reading in plan and ask mode, and writing in code mode', async () => {
    await writeFile(path.join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    const executor = new ToolExecutor();
    for (const mode of ['plan', 'ask'] as const) {
      const read = await executor.execute(call('read_file', { path: 'a.ts' }), ctxFor(mode));
      expect(read.isError).toBeFalsy();
    }
    const create = await executor.execute(call('create_files', { files: [{ path: 'b.ts', content: 'x\n' }] }), ctxFor('code'));
    expect(create.isError).toBeFalsy();
  });
});
