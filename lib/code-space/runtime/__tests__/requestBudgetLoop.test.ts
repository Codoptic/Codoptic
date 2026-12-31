import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { resetFallbackBreakers } from '@/lib/agent/providers/fallback';
import { MODEL_CALL_REQUESTS } from '@/lib/agent/providers/requestBudget';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Through the real loop and the real provider code: every HTTP request is counted at the fetch boundary, and the loop's
// own retries are read from its turn.retried events. Waits are virtual time.

const KEY_ENVS = ['DEEPSEEK_API_KEY_1', 'DEEPSEEK_API_KEY_2', 'DEEPSEEK_API_KEY_3'];
let tmpDir: string;

/**
 * Virtual time for the loop's waits and the key pool's clock, with the real event loop left running: the run writes files,
 * and fake timers that also froze setImmediate would never let that I/O finish.
 */
async function drive<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => (settled = true));
  // Handled here too: the failure may come before the caller awaits it.
  tracked.catch(() => undefined);
  for (let step = 0; step < 4_000 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(60_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-request-budget-'));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  KEY_ENVS.forEach((name) => delete process.env[name]);
  resetKeyPools();
  resetFallbackBreakers();
  await rm(tmpDir, { recursive: true, force: true });
});

async function runWithFailure(keys: number, respond: () => Promise<Response>) {
  KEY_ENVS.forEach((name, i) => {
    if (i < keys) process.env[name] = `sk-loop-${i + 1}`;
    else delete process.env[name];
  });
  resetKeyPools();
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  let requests = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    requests += 1;
    return respond();
  }));
  const runtime: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const ctx = {
    root: tmpDir, runId: 'run-budget', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async (type: string, payload?: Record<string, unknown>) => void runtime.push({ type, payload: payload ?? {} }),
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: read the readme');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const done = await drive(
    loop
      .run(ctx, { session: { id: 'deepseek', model: 'deepseek-chat', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'read the readme' })
      .then((result) => ({ result }), (error: unknown) => ({ error })),
  );
  const retries = runtime.filter((event) => event.type === 'turn.retried').map((event) => event.payload.waitMs as number);
  return { requests, retries, done };
}

describe('one user turn through the loop, during an outage', () => {
  for (const keys of [1, 3]) {
    it(`${keys} key(s), 503 on every request: one step sends ${MODEL_CALL_REQUESTS} requests in all, with the loop's waits`, async () => {
      // The random extra is fixed at its middle (+10%), so the waits are exact.
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const { requests, retries, done } = await runWithFailure(keys, async () => new Response('upstream busy', { status: 503 }));
      expect('error' in done).toBe(true);
      // Every request of the step is counted once, in one budget, however many keys or loop tries.
      expect(requests).toBe(MODEL_CALL_REQUESTS);
      // One key first: a 503 rests the key 10 s, so the first gap is that rest. Three keys: the second try is on key 2, after 5 s (5.5 s with the extra).
      // Then 5, 10, 20, 40, 60, 120, 240 s and 300 s each, with the random extra (+10% here). 11 tries after the first.
      const first = keys === 1 ? 11_000 : 5_500;
      expect(retries).toEqual([first, 11_000, 22_000, 44_000, 66_000, 132_000, 264_000, 270_000, 270_000, 270_000, 270_000]);
    });
  }

  it('a 429 with a stated wait, on three keys: the other keys are still tried at once', async () => {
    const seen: string[] = [];
    KEY_ENVS.forEach((name, i) => (process.env[name] = `sk-loop-${i + 1}`));
    resetKeyPools();
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).Authorization));
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '5' } });
    }));
    const ctx = {
      root: tmpDir, runId: 'run-budget-429', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => undefined, emitRuntime: async () => undefined,
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: read the readme');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const outcome = await drive(loop.run(ctx, { session: { id: 'deepseek', model: 'deepseek-chat', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'read the readme' }).then(() => null, (e: unknown) => e));
    expect(outcome).not.toBeNull();
    expect(seen.slice(0, 3)).toEqual(['Bearer sk-loop-1', 'Bearer sk-loop-2', 'Bearer sk-loop-3']);
  });
});
