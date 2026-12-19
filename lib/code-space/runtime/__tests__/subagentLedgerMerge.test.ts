import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeAgentLoop } from '../codeAgentLoop';
import { PermissionManager } from '../permissionManager';
import { MAX_HELPERS_PER_RUN, SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// Long-horizon audit, group C (F6): a helper whose run throws after an edit must still hand that edit's ledger
// entry to the parent. Otherwise the parent does not know a file on disk changed.

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'subagent-merge-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-merge',
    projectId: 'proj-merge',
    sessionId: 'sess-merge',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map<string, LedgerEntry>(),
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

const session = { id: 'openai' as const, model: 'test', apiKey: '' };

describe('subagent ledger merge survives a failed helper run (audit F6)', () => {
  it('the parent keeps the helper ledger entry when the helper throws', async () => {
    vi.spyOn(CodeAgentLoop.prototype, 'run').mockImplementation(async (ctx) => {
      ctx.ledger.set('touched.ts', { beforeContent: '', afterContent: 'export {};\n', deleted: false, existedBefore: false });
      throw new Error('provider unavailable');
    });
    const parent = makeParent();
    await expect(new SubagentRunner(parent, session, 'demo').spawn({ role: 'implementer', task: 'write touched.ts' })).rejects.toThrow('provider unavailable');
    expect(parent.ledger.get('touched.ts')?.afterContent).toBe('export {};\n');
  });
});

describe('helper fan-out is capped per run (audit F5)', () => {
  it('refuses helpers past the cap without starting them', async () => {
    const run = vi.spyOn(CodeAgentLoop.prototype, 'run').mockResolvedValue({ completed: true, success: true, summary: 'ok', stopReason: 'completed' } as never);
    const runner = new SubagentRunner(makeParent(), session, 'demo');
    const results = [];
    for (let index = 0; index < MAX_HELPERS_PER_RUN + 3; index += 1) {
      results.push(await runner.spawn({ role: 'explorer', task: `look ${index}` }));
    }
    expect(run).toHaveBeenCalledTimes(MAX_HELPERS_PER_RUN);
    expect(results.slice(0, MAX_HELPERS_PER_RUN).every((result) => result.success)).toBe(true);
    const refused = results.slice(MAX_HELPERS_PER_RUN);
    expect(refused.every((result) => result.success === false && /limit reached/.test(result.summary))).toBe(true);
  });
});

