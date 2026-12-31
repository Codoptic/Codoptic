import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { resetFallbackBreakers } from '@/lib/agent/providers/fallback';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Two loops refused together must not ask again in the same millisecond, and the wait shown must be the wait slept.
const KEY_ENVS = ['DEEPSEEK_API_KEY_1', 'DEEPSEEK_API_KEY_2', 'DEEPSEEK_API_KEY_3'];
let tmpDir: string;

async function drive<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => (settled = true));
  // Handled here too: the failure may come before the caller awaits it.
  tracked.catch(() => undefined);
  for (let step = 0; step < 4_000 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-retry-jitter-'));
  KEY_ENVS.forEach((name, i) => (process.env[name] = `sk-jitter-${i + 1}`));
  resetKeyPools();
  resetFallbackBreakers();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  KEY_ENVS.forEach((name) => delete process.env[name]);
  resetKeyPools();
  resetFallbackBreakers();
  await rm(tmpDir, { recursive: true, force: true });
});

/** One loop, three keys, a 503 on every request; returns each request's time and each wait the loop reported. */
async function refusedLoop(random: number) {
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  vi.spyOn(Math, 'random').mockReturnValue(random);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const t0 = Date.now();
  const requestTimes: number[] = [];
  vi.stubGlobal('fetch', vi.fn(async () => {
    requestTimes.push(Date.now() - t0);
    return new Response('upstream busy', { status: 503 });
  }));
  const shown: number[] = [];
  const ctx = {
    root: tmpDir, runId: `run-${random}`, projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async (type: string, payload?: Record<string, unknown>) => {
      if (type === 'turn.retried') shown.push(payload?.waitMs as number);
    },
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: read the readme');
  await drive(loop.run(ctx, { session: { id: 'deepseek', model: 'deepseek-chat', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'read the readme' }).then(() => null, () => null));
  vi.useRealTimers();
  vi.restoreAllMocks();
  return { requestTimes, shown };
}

describe('the random extra on a retry wait', () => {
  it('two loops refused together do not ask again in the same millisecond', async () => {
    const low = await refusedLoop(0);
    const high = await refusedLoop(0.99);
    // The first try is on key 1; the second try is on key 2 once the wait is over.
    expect(low.requestTimes[1]).toBeDefined();
    expect(high.requestTimes[1]).toBeDefined();
    expect(low.requestTimes[1]).not.toBe(high.requestTimes[1]);
  });

  it('the wait shown is the wait slept, to the millisecond', async () => {
    const run = await refusedLoop(0.5);
    expect(run.shown[0]).toBeDefined();
    expect(run.requestTimes[1]! - run.requestTimes[0]!).toBe(run.shown[0]);
    expect(run.shown[0]).toBe(Math.round(5_000 * 1.1));
  });
});
