import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// A helper with no turn limit (the helper's ToolBudget is unlimited) that answers in words with no tool call was sent back for ever once
// the model had nothing more to call: 31 Dec 2026, a saved workflow's step queue ran dry and the step never ended. After a few replies in a
// row with no tool call and no progress, the helper now ends as failed with a plain reason, so the workflow can go on.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-cap-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// The scripted model only ever answers in words. The fallback call after the guard lets a broken loop end, so the test cannot hang.
const SAFETY_STOP = 40;

async function runHelper(): Promise<{ calls: number; success: boolean; summary: string }> {
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call > SAFETY_STOP) return turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, summary: 'stopped by the test' } }] });
    return turn({ stopReason: 'end_turn', text: 'I have the picture. Let me write the report.' });
  });
  const ctx = {
    root: tmpDir, runId: 'run-helper-cap', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent: true,
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: write the report');
  // A helper's budget has no turn limit, as in the subagent runner.
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(), task: 'write the report', requireCompletionCall: true });
  return { calls: call, success: result.success, summary: result.summary ?? '' };
}

describe('a helper that answers in words with no tool call', () => {
  it('ends as failed after a few replies in a row, instead of being sent back for ever', async () => {
    const { calls, success, summary } = await runHelper();
    expect(calls).toBeLessThan(SAFETY_STOP);
    expect(calls).toBeLessThanOrEqual(12);
    expect(success).toBe(false);
    expect(summary).toMatch(/without calling a tool/);
    expect(summary).toMatch(/stopped/);
  });
});
