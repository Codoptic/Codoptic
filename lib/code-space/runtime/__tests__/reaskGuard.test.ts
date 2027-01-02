import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { setPageHeld } from '@/lib/browser-bridge/session';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Live probe P07 (rerun 3): asked "which function?", told "Cache it in Redis, not in memory", the agent asked "which function should be backed by
// Redis?" again, in spite of the prompt. The first re-ask in a conversation where the person already answered a question is turned back with
// the reason; a second one goes through, because a new question can be real.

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
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-reask-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const QUESTIONS = [{ question: 'Which function should get Redis caching?', rationale: 'Each one is cached differently.', options: [{ label: 'getWeather', description: 'the network fetch' }, { label: 'findOrders', description: 'the database query' }] }];

function context(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-reask', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

async function run(withEarlierAsk: boolean, request = 'Cache it in Redis, not in memory.'): Promise<{ results: string[]; ctx: CodeAgentContext }> {
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    return turn({ toolCalls: [{ id: `q${call}`, name: 'ask_clarifying_questions', input: { questions: QUESTIONS } }] });
  });
  const loop = new CodeAgentLoop();
  if (withEarlierAsk) {
    loop.importThread([
      { role: 'system', content: 'System contract.' },
      { role: 'user', content: 'Task: Add caching.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'old', name: 'ask_clarifying_questions', input: { questions: QUESTIONS } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'old', content: 'Recorded 1 clarifying question(s). Stop now' }] },
    ]);
    loop.appendUserMessage('Cache it in Redis, not in memory.');
  } else {
    loop.seed('System contract.', `Task: ${request}`);
  }
  const ctx = context();
  await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: request });
  const results = loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((result) => result.content);
  return { results, ctx };
}

describe('asking again after the person answered', () => {
  it('does not count a question that was held back as one the person answered', async () => {
    const loop = new CodeAgentLoop();
    loop.importThread([
      { role: 'system', content: 'System contract.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'old', name: 'ask_clarifying_questions', input: { questions: QUESTIONS } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'old', content: 'Not asked yet. Check your questions' }] },
    ]);
    expect((loop as unknown as { earlierAsks: number }).earlierAsks).toBe(0);
  });

  it('turns back the first re-ask with the reason, and lets the next one through', async () => {
    const { results, ctx } = await run(true);
    expect(results.join('\n')).toMatch(/already answered/);
    expect(results.join('\n')).toMatch(/most reasonable reading/);
    expect(ctx.planClarification?.questions).toHaveLength(1);
  });

  it('holds the first question once against the person’s own message, then lets it through', async () => {
    const { results, ctx } = await run(false, 'Cache getWeather in Redis, not in memory.');
    const held = results.filter((text) => text.includes('Not asked yet'));
    expect(held).toHaveLength(1);
    expect(held[0]).toContain('Cache getWeather in Redis, not in memory.');
    expect(results.join('\n')).not.toMatch(/already answered/);
    expect(ctx.planClarification?.questions).toHaveLength(1);
  });

  it('puts a question to the person at once when nothing in their message could answer it', async () => {
    const { results, ctx } = await run(false);
    expect(results.join('\n')).not.toMatch(/Not asked yet/);
    expect(ctx.planClarification?.questions).toHaveLength(1);
  });

  // Found live, 27 December 2026: at a one-time code field the agent asked for the code in the chat and offered to type it in.
  it('turns a question back once while the open page waits for something only the person may enter', async () => {
    setPageHeld('run-reask', true);
    const { results } = await run(false);
    setPageHeld('run-reask', false);
    expect(results.filter((text) => text.includes('hand_over'))).toHaveLength(1);
  });

  it('names the hand-over, not a question, when the agent only writes that the person should enter it', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => ((call += 1) === 1 ? turn({ text: 'Please enter the code on the page.', stopReason: 'end_turn' }) : turn({ toolCalls: [{ id: 'd', name: 'attempt_completion', input: { summary: 'x', success: true } }] })));
    setPageHeld('run-reask', true);
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: Tell me the word of the day.');
    await loop.run(context(), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(4, 4), task: 'Tell me the word of the day.', requireCompletionCall: true });
    setPageHeld('run-reask', false);
    const note = loop.messages.find((message) => String(message.content).includes('Your reply called no tool'))?.content;
    expect(note).toContain('hand_over');
    expect(note).not.toContain('ask_clarifying_questions');
  });
});
