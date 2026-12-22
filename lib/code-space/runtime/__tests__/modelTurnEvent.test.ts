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

// Re-bench sys1: the model went 156 s and 289 s between two tool calls, and nothing recorded why. Each model turn now leaves a
// model.turn event with its duration, time to first output, size and tool calls.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'reasoning_delta', delta: 'thinking about it' };
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-model-turn-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('the model.turn event', () => {
  it('records each turn with its timing, size, usage and tool calls', async () => {
    mockedTurn.mockImplementation(async (): Promise<AssistantTurn> => ({
      text: 'Answer.',
      stopReason: 'end_turn',
      usage: { promptTokens: 1200, completionTokens: 40 },
      toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Answered.' } }],
    }));
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const ctx = {
      root: tmpDir, runId: 'run-model-turn', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => {},
      emitRuntime: async (type: string, payload: Record<string, unknown>) => { events.push({ type, payload }); },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: answer');
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(5, 5), task: 'answer', evidenceGate: false });
    const turns = events.filter((event) => event.type === 'model.turn');
    expect(turns.length).toBeGreaterThanOrEqual(1);
    expect(turns[0]!.payload).toMatchObject({ promptTokens: 1200, completionTokens: 40, toolCalls: ['attempt_completion'], stopReason: 'end_turn', reasoningChars: 17, textChars: 7 });
    expect(turns[0]!.payload.ms).toBeGreaterThanOrEqual(0);
    expect(turns[0]!.payload.firstOutputMs).toBeGreaterThanOrEqual(0);
  });
});
