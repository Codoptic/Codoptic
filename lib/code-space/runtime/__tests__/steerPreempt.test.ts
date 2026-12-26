import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { clearSteerQueue, enqueueSteer } from '../steerQueue';
import { requestFinish, takeFinishRequest } from '../finishRequest';

// Parity audit, Claude Code row 4: a message sent with "steer" reaches the model now, not after the whole turn.
// A model reply still streaming is cut off (nothing has run, so nothing is lost). A tool already running is never
// cut off; the calls after it are skipped. A "queue" message still waits for the turn boundary.

const script: Array<(signal?: AbortSignal) => Promise<AssistantTurn>> = [];
const seenMessages: ChatMessage[][] = [];
const offered: number[] = [];
const offeredNames: string[][] = [];

vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithTools: vi.fn(),
  chatTurnWithToolsStream: async function* (_session: unknown, messages: ChatMessage[], tools: Array<{ name: string }>, options?: { signal?: AbortSignal }) {
    offered.push(tools.length);
    offeredNames.push(tools.map((tool) => tool.name));
    seenMessages.push(messages.map((message) => ({ ...message })));
    const next = script.shift();
    if (!next) throw new Error('no scripted turn left');
    const turn = await next(options?.signal);
    yield { type: 'final', turn };
  },
}));

let tmpDir: string;
const RUN = 'run-steer';

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-steer-'));
  script.length = 0;
  seenMessages.length = 0;
  offered.length = 0;
  offeredNames.length = 0;
  clearSteerQueue(RUN);
});

afterEach(async () => {
  clearSteerQueue(RUN);
  await rm(tmpDir, { recursive: true, force: true });
});

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const DONE = turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: false, summary: 'Stopping here.' } }] });

function makeContext(events: string[] = []): CodeAgentContext {
  return {
    root: tmpDir,
    runId: RUN,
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'auto_safe_tools',
    emit: () => undefined,
    emitRuntime: async (type: string) => { events.push(type); },
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

async function run(ctx: CodeAgentContext) {
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Task: do the thing');
  return loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60), task: 'do the thing' });
}

const lastUserText = (messages: ChatMessage[]) => messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');

describe('steer cuts a streaming model reply short', () => {
  it('drops the unfinished reply and asks the model again with the new instruction', async () => {
    const events: string[] = [];
    // First reply never finishes by itself; it ends only when it is cut off.
    script.push((signal) => new Promise<AssistantTurn>((_resolve, reject) => {
      setTimeout(() => enqueueSteer(RUN, 'use postgres instead', 'steer'), 20);
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    script.push(async () => DONE);
    const result = await run(makeContext(events));
    expect(result.completed).toBe(true);
    expect(events).toContain('turn.preempted');
    expect(seenMessages).toHaveLength(2);
    expect(lastUserText(seenMessages[0]!)).not.toContain('use postgres instead');
    expect(lastUserText(seenMessages[1]!)).toContain('use postgres instead');
  });

  it('a queued message does not cut the reply; it waits for the turn boundary', async () => {
    const events: string[] = [];
    script.push(async () => {
      enqueueSteer(RUN, 'also add tests', 'queue');
      return turn({ text: 'thinking', toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] });
    });
    script.push(async () => DONE);
    const result = await run(makeContext(events));
    expect(result.completed).toBe(true);
    expect(events).not.toContain('turn.preempted');
    expect(lastUserText(seenMessages[1]!)).toContain('also add tests');
  });

  it('a run that was stopped is still stopped, not mistaken for a steer', async () => {
    const controller = new AbortController();
    script.push((signal) => new Promise<AssistantTurn>((_resolve, reject) => {
      setTimeout(() => controller.abort(), 10);
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Task: do the thing');
    const result = await loop.run(makeContext(), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60), task: 'do the thing', signal: controller.signal });
    expect(result.completed).toBe(false);
    expect(result.stopReason).toBe('aborted');
  });
});

describe('steer skips the calls after the one that is running', () => {
  it('the running call finishes, the later ones are answered as not run, and the model sees the instruction', async () => {
    script.push(async () => turn({
      toolCalls: [
        { id: 'a', name: 'list_files', input: { path: '.' } },
        { id: 'b', name: 'list_files', input: { path: '.' } },
        { id: 'c', name: 'list_files', input: { path: '.' } },
      ],
    }));
    script.push(async () => DONE);
    const ctx = makeContext();
    let started = 0;
    const originalEmit = ctx.emit;
    ctx.emit = (event: Parameters<typeof originalEmit>[0]) => {
      // The steer lands while the first call is being recorded.
      if ((event as { type?: string }).type === 'tool_start' && ++started === 1) enqueueSteer(RUN, 'stop listing, read the README', 'steer');
      return originalEmit(event);
    };
    const result = await run(ctx);
    expect(result.completed).toBe(true);
    const second = seenMessages[1]!;
    const results = second.filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []);
    expect(results.map((r) => r.toolCallId)).toEqual(['a', 'b', 'c']);
    expect(results[0]!.content).not.toMatch(/^Not run/);
    expect(results[1]!.content).toMatch(/Not run: the user sent a new instruction/);
    expect(results[2]!.content).toMatch(/Not run: the user sent a new instruction/);
    expect(lastUserText(second)).toContain('stop listing, read the README');
  });
});

describe('a message sent while a helper works', () => {
  const helper = () => Object.assign(makeContext(), { isSubagent: true });

  it('ends the helper on an urgent message and leaves it for the main agent', async () => {
    script.push((signal) => new Promise<AssistantTurn>((_resolve, reject) => {
      setTimeout(() => enqueueSteer(RUN, 'use postgres instead', 'steer'), 20);
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const result = await run(helper());
    expect(result.stopReason).toBe('user_message');
    script.push(async () => DONE);
    await run(makeContext());
    expect(lastUserText(seenMessages.at(-1)!)).toContain('use postgres instead');
  });

  it('does not take a queued message from the main agent', async () => {
    enqueueSteer(RUN, 'also update the README', 'queue');
    script.push(async () => DONE);
    expect((await run(helper())).stopReason).toBe('completed');
    expect(lastUserText(seenMessages.at(-1)!)).not.toContain('README');
    script.push(async () => DONE);
    await run(makeContext());
    expect(lastUserText(seenMessages.at(-1)!)).toContain('also update the README');
  });
});

// Live, 26 December 2026: "Stop after this step" was only a message, and the model worked on for 25 more replies.
describe('stop after this step', () => {
  const look = (id: string) => async () => turn({ toolCalls: [{ id, name: 'list_files', input: { path: '.' } }] });

  afterEach(() => void takeFinishRequest(RUN));

  it('closes the tools after a few turns when the model just goes on', async () => {
    script.push(async () => { requestFinish(RUN); return look('a')(); }, look('b'), look('c'), look('d'), async () => turn({ text: 'Half is done.', toolCalls: [{ id: 'x', name: 'list_files', input: {} }] }), look('never'));
    const result = await run(makeContext());
    expect(result).toMatchObject({ stopReason: 'user_finish', summary: 'Half is done.' });
    expect(script).toHaveLength(1);
    expect(offered.at(-1)).toBe(0);
    expect(offeredNames[0]).toContain('spawn_subagent');
    expect(offeredNames.slice(1).flat()).not.toContain('spawn_subagent');
    expect(offered.slice(0, -1).every((count) => count > 0)).toBe(true);
  });

  it('ends at once when the agent says where it stands', async () => {
    script.push(async () => { requestFinish(RUN); return look('a')(); }, async () => turn({ text: 'Done with that step. The rest is left.', stopReason: 'end_turn' }), look('never'));
    expect(await run(makeContext())).toMatchObject({ stopReason: 'user_finish' });
    expect(script).toHaveLength(1);
  });
});
