import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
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

// A goal (driveToGoal) through a three-hour outage of all three keys, then an answer. Every request is counted at fetch;
// the goal's own outage wait is the real code. Rows go to OUTAGE_TABLE_OUT as "goal-3h" when that is set.

const HOUR = 3_600_000;
const KEY_ENVS = ['DEEPSEEK_API_KEY_1', 'DEEPSEEK_API_KEY_2', 'DEEPSEEK_API_KEY_3'];
const rows: Array<Record<string, unknown>> = [];
let dir = '';
const saved: Record<string, string | undefined> = {};

async function drive<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => (settled = true));
  // Handled here too: the failure may come before the caller awaits it.
  tracked.catch(() => undefined);
  for (let step = 0; step < 400_000 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
    // A file still being read or written takes no fake time: on a busy computer it took minutes of it, and the wait looked too long.
    while (!settled && process.getActiveResourcesInfo().some((name) => name.startsWith('FSReq'))) await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'goal-outage-'));
  for (const name of ['CODOPTIC_STATE_DIR', 'CODE_SPACE_SESSION_THREAD_DIR']) saved[name] = process.env[name];
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  KEY_ENVS.forEach((name, i) => (process.env[name] = `sk-goal-${i + 1}`));
  resetKeyPools();
  resetFallbackBreakers();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  KEY_ENVS.forEach((name) => delete process.env[name]);
  resetKeyPools();
  resetFallbackBreakers();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a goal through a three-hour outage', () => {
  it('carries on when the outage ends, and counts its requests per hour', async () => {
    const { createGoal, updateGoal } = await import('../goalStore');
    const { driveToGoal } = await import('../run/goalDriver');
    const root = path.join(dir, 'project');
    await mkdir(root);
    await writeFile(path.join(root, 'README.md'), '# x\n', 'utf8');
    const request = { sessionId: 's-goal', projectRoot: root, projectName: 'p', messages: [{ role: 'user' as const, content: 'read the readme' }], mode: 'code' as const, model: 'deepseek-chat', providerId: 'deepseek' as const, apiKey: '', openTabs: [], toolBudget: 80, autonomy: 'full_access_local' as const, attachments: [] };
    const goal = await createGoal({ condition: 'the readme is read', maxMs: 8 * HOUR, root, request: request as never });
    await updateGoal(goal.sessionId, (record) => {
      record.runId = 'r';
    });
    const outageEnd = 3 * HOUR;
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t0 = Date.now();
    let requests = 0;
    let answeredAt: number | undefined;
    vi.stubGlobal('fetch', vi.fn(async () => {
      requests += 1;
      const elapsed = Date.now() - t0;
      if (elapsed < outageEnd) return new Response('upstream busy', { status: 503 });
      if (answeredAt === undefined) answeredAt = elapsed;
      const body = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }));
    const ctx = {
      root, runId: 'r', projectId: 'p', sessionId: 's-goal', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => undefined,
      emitRuntime: async () => undefined,
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: read the readme');
    const options = { session: { id: 'deepseek', model: 'deepseek-chat', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'read the readme', unattendedWaitMs: 8 * HOUR };
    const result = await drive(
      driveToGoal({
        goal: { ...goal, runId: 'r' } as never,
        loop,
        ctx,
        options: options as never,
        session: options.session as never,
        prompt: 'read the readme',
        newBudget: () => new ToolBudget(10, 10),
        judge: async () => ({ met: true, reason: 'ok' }) as never,
      }).then((r) => ({ r }), (e: unknown) => ({ e: (e as Error).message })),
    );
    const endedAt = Date.now() - t0;
    const carriedOn = answeredAt !== undefined && 'r' in result;
    const row = {
      table: 'goal-3h',
      requestsPerHourInOutage: Math.round((requests / (answeredAt === undefined ? endedAt / HOUR : outageEnd / HOUR)) * 10) / 10,
      requests,
      secondsFromOutageEndToCarryingOn: answeredAt === undefined ? null : Math.round((answeredAt - outageEnd) / 1000),
      carriedOn,
      endedSeconds: Math.round(endedAt / 1000),
      outcome: 'r' in result ? 'finished' : result.e,
    };
    rows.push(row);
    expect(carriedOn).toBe(true);
    expect(row.secondsFromOutageEndToCarryingOn).toBeLessThanOrEqual(300);
    expect(row.requestsPerHourInOutage).toBeLessThanOrEqual(24);
    if (process.env.OUTAGE_TABLE_OUT) await writeFile(`${process.env.OUTAGE_TABLE_OUT}.goal.json`, JSON.stringify(rows, null, 2), 'utf8');
  }, 120_000);
});
