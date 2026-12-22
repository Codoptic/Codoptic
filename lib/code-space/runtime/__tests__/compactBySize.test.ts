import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys3b: a 194k-token thread on a 1M-token model was summarised because it held more than 240 messages.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      yield { type: 'final', turn };
    },
  };
});

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-compact-size-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('a long thread of small messages', () => {
  it('is not compacted while it fits the model window', async () => {
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'Done.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const events: string[] = [];
    const ctx = {
      root: tmpDir, runId: 'run-size', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => {}, emitRuntime: async (type: string) => { events.push(type); },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going');
    for (let index = 0; index < 300; index += 1) loop.messages.push({ role: index % 2 ? 'assistant' : 'user', content: `step ${index}` });
    await loop.run(ctx, { session: { id: 'freerouter', model: 'nvidia/nvidia/nemotron-3-ultra-550b-a55b', apiKey: '' }, budget: new ToolBudget(5, 5), task: 'keep going', requireCompletionCall: false });
    expect(events).not.toContain('context.compacted');
    expect(loop.messages.filter((message) => message.content.startsWith('step ')).length).toBe(300);
  });
});
