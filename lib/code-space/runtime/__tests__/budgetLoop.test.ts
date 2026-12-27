import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { recordModelReply } from '@/lib/analytics/record';
import { resetUsageForTests } from '@/lib/analytics/ledger';
import { resetBudgetHoldsForTests, saveBudgetSettings } from '@/lib/analytics/budgets';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// A token budget stops a run between two replies, never inside one, and the next message in that conversation goes on past it.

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
vi.mock('@/lib/alerts/service', () => ({ alertBudget: vi.fn(async () => undefined) }));

const mockedTurn = vi.mocked(chatTurnWithTools);
const setupState = process.env.CODOPTIC_STATE_DIR;
let tmpDir: string;
let stateDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'budget-loop-project-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'budget-loop-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetUsageForTests();
  resetBudgetHoldsForTests();
  mockedTurn.mockReset();
});

afterEach(async () => {
  resetUsageForTests();
  resetBudgetHoldsForTests();
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  if (setupState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setupState;
});

const DONE: AssistantTurn = { text: 'Done.', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }], stopReason: 'end_turn' };

function context(sessionId: string): CodeAgentContext {
  return {
    root: tmpDir,
    runId: `run-${sessionId}-${Math.random()}`,
    projectId: 'proj-1',
    sessionId,
    autonomy: 'auto_safe_tools',
    emit: () => undefined,
    emitRuntime: async () => undefined,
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

const MODEL = 'budget-loop-model';

async function message(sessionId: string) {
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Task: build the thing');
  return loop.run(context(sessionId), {
    session: { id: 'openai', model: MODEL, apiKey: '' },
    budget: new ToolBudget(40, 60),
    task: 'build the thing',
  });
}

describe('token budget in the run loop', () => {
  it('a run that starts over its limit makes no model call and says when it starts again', async () => {
    saveBudgetSettings({ on: true, standard: {}, models: { [MODEL]: { day: 1000 } }, agents: {} });
    recordModelReply({ provider: 'openai', model: MODEL, usage: { promptTokens: 5000, completionTokens: 0 }, estimatedInput: 0, estimatedOutput: 0 });
    mockedTurn.mockResolvedValue(DONE);
    const result = await message('conv-over');
    expect(result.stopReason).toBe('budget_used');
    expect(result.summary).toMatch(/has used .* of its day limit of 1K/);
    expect(result.summary).toMatch(/starts again/);
    expect(mockedTurn).not.toHaveBeenCalled();
  });

  it('stops after the reply that reached the limit has finished, and not inside it', async () => {
    saveBudgetSettings({ on: true, standard: {}, models: { [MODEL]: { day: 1000 } }, agents: {} });
    mockedTurn.mockImplementation(async () => {
      // The reply uses more than the limit while it is being made; it still completes.
      recordModelReply({ provider: 'openai', model: MODEL, usage: { promptTokens: 1500, completionTokens: 0 }, estimatedInput: 0, estimatedOutput: 0 });
      return { text: 'working', toolCalls: [{ id: 'step', name: 'no_such_tool', input: {} }], stopReason: 'tool_use' };
    });
    const result = await message('conv-mid');
    expect(result.stopReason).toBe('budget_used');
    expect(mockedTurn).toHaveBeenCalledTimes(1);
  });

  it('the next message in that conversation goes on past the limit until it resets', async () => {
    saveBudgetSettings({ on: true, standard: {}, models: { [MODEL]: { day: 1000 } }, agents: {} });
    recordModelReply({ provider: 'openai', model: MODEL, usage: { promptTokens: 5000, completionTokens: 0 }, estimatedInput: 0, estimatedOutput: 0 });
    mockedTurn.mockResolvedValue(DONE);
    expect((await message('conv-go')).stopReason).toBe('budget_used');
    expect(mockedTurn).not.toHaveBeenCalled();
    const next = await message('conv-go');
    // The run goes on and finishes; its completion check may take a second reply, so the count is not pinned.
    expect(next.stopReason).toBe('completed');
    expect(mockedTurn).toHaveBeenCalled();
  });

  it('a conversation that did not write again stays held', async () => {
    saveBudgetSettings({ on: true, standard: {}, models: { [MODEL]: { day: 1000 } }, agents: {} });
    recordModelReply({ provider: 'openai', model: MODEL, usage: { promptTokens: 5000, completionTokens: 0 }, estimatedInput: 0, estimatedOutput: 0 });
    mockedTurn.mockResolvedValue(DONE);
    expect((await message('conv-other')).stopReason).toBe('budget_used');
    expect((await message('conv-other-2')).stopReason).toBe('budget_used');
  });
});
