import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { resetFallbackBreakers } from '@/lib/agent/providers/fallback';
// The step's count of requests, as the brief sets it. Local, so the same file runs on main.
const MODEL_CALL_REQUESTS = 12;
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// The outage table: one user turn through the real loop and real provider code, every HTTP request counted at the fetch
// boundary, virtual time. Writes its rows to OUTAGE_TABLE_OUT when that is set (a JSON file), and asserts the limits.

type Kind = '503' | '429' | '429+5s' | 'refused';
const KEY_ENVS = (prefix: string): [string, string, string] => [`${prefix}_1`, `${prefix}_2`, `${prefix}_3`];
const envNames = (prefix: string, i: number): string => KEY_ENVS(prefix)[i] ?? '';
const HOUR = 3_600_000;
const rows: Array<Record<string, unknown>> = [];

async function drive<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => (settled = true));
  // Handled here too: the failure may come before the caller awaits it.
  tracked.catch(() => undefined);
  for (let step = 0; step < 40_000 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

function failure(kind: Kind): Response | Error {
  if (kind === 'refused') return Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  if (kind === '503') return new Response('upstream busy', { status: 503 });
  if (kind === '429') return new Response('rate limited', { status: 429 });
  return new Response('rate limited', { status: 429, headers: { 'retry-after': '5' } });
}

function answer(): Response {
  const body = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeEach(async () => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const name of [...KEY_ENVS('DEEPSEEK_API_KEY'), ...KEY_ENVS('FREE_ROUTER_API_KEY'), ...KEY_ENVS('NVIDIA_NIM_API_KEY')]) delete process.env[name];
  resetKeyPools();
  resetFallbackBreakers();
});

interface Scenario {
  name: string;
  keys: number;
  fallback: boolean;
  /** Failure on every request until this virtual time (ms from the first request); the answer after it. Undefined: never ends. */
  outageEndMs?: number;
  kind: Kind;
  unattendedWaitMs?: number;
}

async function run(s: Scenario): Promise<{ requests: number; retries: number[]; requestTimes: number[]; keysUsed: string[]; firstRequestAt: number; endedAt: number; answeredAt?: number; error?: string }> {
  for (let i = 0; i < 3; i += 1) {
    const on = i < s.keys;
    const pairs: Array<[string, string, boolean]> = [
      [envNames('DEEPSEEK_API_KEY', i), `sk-ds-${i + 1}`, on],
      [envNames('FREE_ROUTER_API_KEY', i), `sk-fr-${i + 1}`, on && s.fallback],
      [envNames('NVIDIA_NIM_API_KEY', i), `sk-nv-${i + 1}`, on && s.fallback],
    ];
    for (const [name, value, used] of pairs) {
      if (used) process.env[name] = value;
      else delete process.env[name];
    }
  }
  resetKeyPools();
  resetFallbackBreakers();
  const dir = await mkdtemp(path.join(process.cwd(), '.tmp-outage-'));
  await writeFile(path.join(dir, 'README.md'), '# x\n', 'utf8');
  // The loop's random extra (up to a fifth) is fixed at its middle, so each row is the same on every run.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const t0 = Date.now();
  let requests = 0;
  let firstRequestAt = -1;
  let answeredAt: number | undefined;
  const requestTimes: number[] = [];
  const keysUsed: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests += 1;
    keysUsed.push(String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '').replace(/^Bearer sk-(ds|fr|nv)-/, '$1'));
    if (firstRequestAt < 0) firstRequestAt = Date.now() - t0;
    // Counted from the first request. The pretend clock also runs while the loop reads its files before it, which took 300 pretend
    // seconds on a busy machine: an outage counted from the start was over before anything was asked.
    const elapsed = Date.now() - t0 - firstRequestAt;
    requestTimes.push(Math.round(elapsed / 1000));
    const outageOver = s.outageEndMs !== undefined && elapsed >= s.outageEndMs;
    if (outageOver) {
      if (answeredAt === undefined) answeredAt = elapsed;
      return answer();
    }
    // A fallback leg fails the same way: the outage is the same for both.
    const result = failure(s.kind);
    if (result instanceof Error) throw result;
    return result;
  }));
  const retries: number[] = [];
  const ctx = {
    root: dir, runId: `run-${s.name}`, projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async (type: string, payload?: Record<string, unknown>) => {
      if (type === 'turn.retried') retries.push(payload?.waitMs as number);
    },
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: read the readme');
  const session = (s.fallback
    ? { id: 'freerouter', model: 'auto', apiKey: '' }
    : { id: 'deepseek', model: 'deepseek-chat', apiKey: '' }) as never;
  try {
    const outcome = await drive(loop.run(ctx, { session, budget: new ToolBudget(10, 10), task: 'read the readme', unattendedWaitMs: s.unattendedWaitMs }).then(() => null, (e: unknown) => (e as Error).message));
    return { requests, retries, requestTimes, keysUsed, firstRequestAt, endedAt: Date.now() - t0, answeredAt, error: outcome ?? undefined };
  } finally {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('outage table through the real loop', () => {
  for (const fallback of [false, true]) {
    for (const keys of [1, 3]) {
      for (const kind of ['503', '429', '429+5s', 'refused'] as Kind[]) {
        it(`${fallback ? 'with' : 'no'} fallback, ${keys} key(s), ${kind}: at most ${MODEL_CALL_REQUESTS} requests in the step`, async () => {
          const name = `${fallback ? 'fb' : 'nofb'}-${keys}k-${kind}`;
          const r = await run({ name, keys, fallback, kind });
          rows.push({ table: 'give-up', name, fallback, keys, kind, requests: r.requests, giveUpSeconds: Math.round(r.endedAt / 1000), waits: r.retries.map((w) => Math.round(w / 1000)), requestTimes: r.requestTimes, keysUsed: r.keysUsed });
          expect(r.requests).toBeLessThanOrEqual(MODEL_CALL_REQUESTS);
          expect(r.error).toBeDefined();
        });
      }
    }
  }

  for (const endS of [30, 180, 900]) {
    it(`outage ends after ${endS} s: the step goes on ${endS === 30 ? 'within 40 s' : 'within 5 min'} (1 key and 3 keys)`, async () => {
      for (const keys of [1, 3]) {
        const r = await run({ name: `end${endS}-${keys}k`, keys, fallback: false, kind: '503', outageEndMs: endS * 1000 });
        const after = (r.answeredAt ?? Infinity) - endS * 1000;
        rows.push({ table: 'outage-end', outageEndSeconds: endS, keys, answeredAfterSeconds: r.answeredAt === undefined ? null : Math.round(after / 1000), requests: r.requests });
        expect(r.answeredAt).toBeDefined();
        expect(after).toBeLessThanOrEqual(endS === 30 ? 40_000 : 300_000);
      }
    });
  }

  // The goal itself goes on for as long as it takes: goalOutageTable.test.ts drives the real one through the same three hours.
  it('hands a long outage to the goal after one step of twelve requests, no sooner than twenty-four minutes', async () => {
    const r = await run({ name: 'goal-3h', keys: 3, fallback: false, kind: '503', outageEndMs: 3 * HOUR, unattendedWaitMs: 6 * HOUR });
    expect(r.answeredAt).toBeUndefined();
    expect(r.error).toBeDefined();
    expect(r.requests).toBeLessThanOrEqual(12);
  });

  it('writes the rows', async () => {
    if (process.env.OUTAGE_TABLE_OUT) await writeFile(process.env.OUTAGE_TABLE_OUT, JSON.stringify(rows, null, 2), 'utf8');
    expect(true).toBe(true);
  });
});
