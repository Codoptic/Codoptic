import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop, MAX_TRANSIENT_TURN_RETRIES, transientTurnWait } from '../codeAgentLoop';
import { MODEL_CALL_REQUESTS } from '@/lib/agent/providers/requestBudget';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench round 5, writer-guard phase A: FreeRouter sent "Upstream quota is temporarily exhausted" in the middle of a
// streamed reply. The provider cannot retry once a reply has started streaming, so the error ended a ten-minute run.
// The loop now asks again from the same history after a wait.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const midStream = () => Object.assign(new Error('freerouter stream error: Upstream quota is temporarily exhausted (rate_limit_exceeded)'), { status: 429, emitted: true, retryAfterMs: 1 });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-turn-retry-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

/** Virtual time for the loop's waits (the schedule is minutes long); the event loop stays live for file I/O. */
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

async function run(script: Array<Partial<AssistantTurn> | (() => Error)>) {
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    const step = script[Math.min(call++, script.length - 1)]!;
    if (typeof step === 'function') throw step();
    return turn(step);
  });
  const statuses: string[] = [];
  const runtime: string[] = [];
  const ctx = {
    root: tmpDir, runId: 'run-retry', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (event: AgentSSEEvent) => {
      if (event.type === 'agent_status') statuses.push(event.status.title);
    },
    emitRuntime: async (type: string) => void runtime.push(type),
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: read the readme');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const result = await drive(loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'read the readme' }));
  vi.useRealTimers();
  return { result, statuses, runtime, calls: call, messages: loop.messages };
}

describe('a model turn that fails for a passing reason', () => {
  it('is asked again from the same history, and the run goes on', async () => {
    const { result, statuses, runtime, calls, messages } = await run([midStream, midStream, turn({ stopReason: 'end_turn', text: 'The readme is one heading.' })]);
    expect(calls).toBe(3);
    expect(result.success).toBe(true);
    expect(runtime.filter((type) => type === 'turn.retried')).toHaveLength(2);
    expect(statuses.some((title) => title.includes('asking again'))).toBe(true);
    // Nothing of a failed turn reaches the history.
    expect(messages.filter((message) => message.role === 'assistant')).toHaveLength(1);
  });

  it('ends the run once the retries are spent', async () => {
    const { calls } = await run([midStream]).catch((err: Error) => ({ calls: mockedTurn.mock.calls.length, err })) as { calls: number };
    expect(calls).toBe(MODEL_CALL_REQUESTS);
  });
});

describe('transientTurnWait', () => {
  it('waits on rate limits, upstream errors, stalls and dropped connections, doubling from 5 s to a 60 s cap', () => {
    expect(transientTurnWait(Object.assign(new Error('x'), { status: 429 }), 0)).toBe(5_000);
    expect(transientTurnWait(Object.assign(new Error('x'), { status: 502 }), 1)).toBe(10_000);
    expect(transientTurnWait(Object.assign(new Error('Stream sent no data for 150s'), { timedOut: true }), 4)).toBe(60_000);
    expect(transientTurnWait(new TypeError('fetch failed'), 0)).toBe(5_000);
    expect(transientTurnWait(Object.assign(new Error('x'), { status: 429, retryAfterMs: 30_000 }), 0)).toBe(30_000);
  });

  it('does not retry a request the provider refused for good, or past the limit', () => {
    expect(transientTurnWait(Object.assign(new Error('bad request'), { status: 400 }), 0)).toBeUndefined();
    expect(transientTurnWait(Object.assign(new Error('x'), { status: 404, code: 'model_not_entitled' }), 0)).toBeUndefined();
    expect(transientTurnWait(Object.assign(new Error('You exceeded your current quota'), { status: 429 }), 0)).toBeUndefined();
    // A step's tries are ended by its count of requests (see the loop), not by a number of retries.
    expect(transientTurnWait(Object.assign(new Error('x'), { status: 429 }), MAX_TRANSIENT_TURN_RETRIES)).toBe(300_000);
  });
});
