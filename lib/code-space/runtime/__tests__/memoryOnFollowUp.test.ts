// @vitest-environment node
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { finishAsk } from '../run/askMode';
import { finishPlan } from '../run/planMode';
import type { MemoryContext } from '../memoryManager';

// A follow-up in the same conversation must carry the project memory as it is now. Ask and plan used to keep the copy the
// first message had, while code mode replaced it. The budget line shows which memory a turn was given.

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
let root: string;

beforeEach(async () => {
  mockedTurn.mockReset();
  mockedTurn.mockResolvedValue({ text: 'Noted.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
  root = await mkdtemp(path.join(os.tmpdir(), 'memory-follow-up-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const memory = (usedChars: number): MemoryContext => ({ entries: [], recommendedFiles: [], budget: { usedChars, budgetChars: 40_000 } });
const request = (sessionId: string, prompt: string, mode: 'ask' | 'plan') =>
  ({
    sessionId,
    projectRoot: root,
    projectName: 'demo',
    messages: [{ role: 'user', content: prompt }],
    mode,
    model: 'test',
    providerId: 'openai',
    apiKey: 'test-key',
    openTabs: [],
    toolBudget: 20,
    autonomy: 'suggest_only',
    attachments: [],
    continuesSession: true,
  }) as never;
const noop = async () => {};
const sufficiency = { status: 'sufficient', confidence: 'high', score: 100, blockers: [], warnings: [], requiredEvidence: [], recommendedRecall: [] } as never;

describe('ask and plan follow-ups carry the current project memory', () => {
  it('ask: the follow-up sends the memory of this turn, not the copy the first message had', async () => {
    const context = { files: [] } as never;
    await finishAsk(new AgentRuntime(), request('s-ask', 'where is auth?', 'ask'), root, 'where is auth?', context, () => undefined, noop, 'run-1', {} as never, [], sufficiency, memory(111));
    await finishAsk(new AgentRuntime(), request('s-ask', 'and billing?', 'ask'), root, 'and billing?', context, () => undefined, noop, 'run-2', {} as never, [], sufficiency, memory(222));
    expect(mockedTurn.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(mockedTurn.mock.calls.at(-1))).toContain('Memory budget: 222 of');
  });

  it('plan: the follow-up sends the memory of this turn, not the copy the first message had', async () => {
    const context = { files: [] } as never;
    await finishPlan(new AgentRuntime(), request('s-plan', 'plan the export', 'plan'), root, 'plan the export', context, [], () => undefined, noop, 'run-3', [], [], sufficiency, memory(111));
    await finishPlan(new AgentRuntime(), request('s-plan', 'add a CSV option too', 'plan'), root, 'add a CSV option too', context, [], () => undefined, noop, 'run-4', [], [], sufficiency, memory(222));
    expect(JSON.stringify(mockedTurn.mock.calls.at(-1))).toContain('Memory budget: 222 of');
  });
});
