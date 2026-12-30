import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeAgentLoop } from '../codeAgentLoop';
import { PermissionManager } from '../permissionManager';
import { SubagentRunner } from '../subagentRunner';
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
    // A helper's failure is its result, never a success and never an exception the caller has to catch.
    const result = await new SubagentRunner(parent, session, 'demo').spawn({ role: 'implementer', task: 'write touched.ts' });
    expect(result.success).toBe(false);
    expect(result.failure?.message).toContain('provider unavailable');
    expect(result.summary).toContain('provider unavailable');
    expect(parent.ledger.get('touched.ts')?.afterContent).toBe('export {};\n');
  });
});

describe('a provider that cannot answer a helper', () => {
  const missing = () => Object.assign(new Error('No key can call the model'), { code: 'model_not_entitled', status: 404 });
  const finished = { completed: true, success: true, summary: 'Wrote it.', stopReason: 'completion' };

  it('is waited out, so the helper goes on with its work', async () => {
    let calls = 0;
    vi.spyOn(CodeAgentLoop.prototype, 'run').mockImplementation(async () => {
      calls += 1;
      if (calls <= 3) throw missing();
      return finished as never;
    });
    const result = await new SubagentRunner(makeParent(), session, 'demo', { outageWaitUnitMs: 1 }).spawn({ role: 'implementer', task: 'write touched.ts' });
    expect(result).toMatchObject({ success: true, summary: 'Wrote it.' });
    expect(calls).toBeGreaterThanOrEqual(4);
  });

  it('ends the helper with a typed failure for a caller that pauses by itself', async () => {
    vi.spyOn(CodeAgentLoop.prototype, 'run').mockRejectedValue(missing());
    const result = await new SubagentRunner(makeParent(), session, 'demo', { outageWaitUnitMs: 1 }).spawn({ role: 'implementer', task: 'write touched.ts', endOnOutage: true });
    expect(result).toMatchObject({ success: false, failure: { kind: 'model_missing' } });
  });

  it('ends at once when only this helper was given a model nobody can call', async () => {
    const run = vi.spyOn(CodeAgentLoop.prototype, 'run').mockRejectedValue(missing());
    run.mockClear();
    const result = await new SubagentRunner(makeParent(), session, 'demo').spawn({ role: 'implementer', task: 'write touched.ts', model: 'no-such-model' });
    expect(result).toMatchObject({ success: false, failure: { kind: 'model_missing' } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the helper is stopped', async () => {
    vi.spyOn(CodeAgentLoop.prototype, 'run').mockRejectedValue(missing());
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const result = await new SubagentRunner(makeParent(), session, 'demo').spawn({ role: 'implementer', task: 'write touched.ts', signal: stop.signal });
    expect(result.success).toBe(false);
  });
});

describe('helper fan-out', () => {
  it('has no cap: every helper asked for runs, all at once, with no turn or change limit', async () => {
    let atWork = 0;
    let most = 0;
    const budgets: Array<{ maxTurns?: number; max: number }> = [];
    const run = vi.spyOn(CodeAgentLoop.prototype, 'run').mockImplementation(async (_ctx, opts) => {
      budgets.push(opts.budget as unknown as { maxTurns?: number; max: number });
      most = Math.max(most, (atWork += 1));
      await new Promise((done) => setTimeout(done, 1_000));
      atWork -= 1;
      return { completed: true, success: true, summary: 'ok', stopReason: 'completed' } as never;
    });
    const runner = new SubagentRunner(makeParent(), session, 'demo');
    const results = await Promise.all(Array.from({ length: 200 }, (_, index) => runner.spawn({ role: 'explorer', task: `look ${index}` })));
    expect(run).toHaveBeenCalledTimes(200);
    expect(results.every((result) => result.success)).toBe(true);
    expect(most).toBe(200);
    expect(budgets.every((budget) => budget.maxTurns === Infinity && budget.max === Infinity)).toBe(true);
  });
});

