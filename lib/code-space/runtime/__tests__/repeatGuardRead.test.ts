import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { RepeatGuard } from '../repeatGuard';

// Real read_file outputs, fed to the guard the way the loop does: check, run, record.
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-guard-read-'));
  await writeFile(path.join(root, 'big.txt'), Array.from({ length: 432 }, (_, i) => `line ${i + 1}`).join('\n') + '\n', 'utf8');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctx = (): CodeAgentContext => ({
  root, runId: 'run-guard', projectId: 'p', sessionId: 's-guard', autonomy: 'full_access_local',
  emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
  editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
  registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
} as unknown as CodeAgentContext);

async function readThrough(guard: RepeatGuard, executor: ToolExecutor, context: CodeAgentContext, input: Record<string, unknown>) {
  const call: ToolCall = { id: 'r', name: 'read_file', input };
  guard.check('read_file', input);
  const result = await executor.execute(call, context);
  return guard.record('read_file', input, result.content, false);
}

describe('repeat guard and reads past the end', () => {
  it('warns at the fifth read of the same dead end, though each read asks for other lines', async () => {
    const guard = new RepeatGuard();
    const executor = new ToolExecutor();
    const context = ctx();
    const verdicts: string[] = [];
    for (let start = 433; verdicts.length < 5; start += 23) {
      verdicts.push(await readThrough(guard, executor, context, { path: 'big.txt', startLine: start }));
    }
    expect(verdicts.slice(0, 4)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(verdicts[4]).toBe('warn-near');
  });

  it('does not warn when paging through a file in distinct ranges', async () => {
    const guard = new RepeatGuard();
    const executor = new ToolExecutor();
    const context = ctx();
    const verdicts: string[] = [];
    for (let start = 1; start <= 432; start += 100) {
      verdicts.push(await readThrough(guard, executor, context, { path: 'big.txt', startLine: start, endLine: start + 99 }));
    }
    expect(verdicts.every((verdict) => verdict === 'ok')).toBe(true);
  });

  it('does not warn for distinct reads of two different lines of one file', async () => {
    const guard = new RepeatGuard();
    const executor = new ToolExecutor();
    const context = ctx();
    const verdicts: string[] = [];
    for (const start of [1, 2, 3, 4, 5, 6]) {
      verdicts.push(await readThrough(guard, executor, context, { path: 'big.txt', startLine: start, endLine: start }));
    }
    expect(verdicts.every((verdict) => verdict === 'ok')).toBe(true);
  });
});
