import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

// Re-bench sys4: after writing SPEC.md the model ran the project's client build, which was already failing; the failure
// was held as the run's to fix, and the model installed vite into client/package.json for a documentation task.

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

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-doc-check-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('a check that fails after the run changed only documentation', () => {
  it('is shown to the model but does not hold completion', async () => {
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { build: 'node -e "process.exit(1)"' } }), 'utf8');
    vi.mocked(chatTurnWithTools)
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'w', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n', reason: 'spec' }] } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'b', name: 'run_command', input: { command: 'npm run build' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'd', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' } }] }))
      .mockResolvedValue(turn({ stopReason: 'end_turn', text: 'stop' }));
    const ctx = {
      root: tmpDir, runId: 'run-doc', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write SPEC.md');
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'write SPEC.md', requireCompletionCall: true, evidenceGate: false });
    const results = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content);
    expect(results.some((content) => /Cannot complete: a validation or verification command failed/.test(content))).toBe(false);
    expect(vi.mocked(chatTurnWithTools).mock.calls.length).toBe(3);
  });
});
