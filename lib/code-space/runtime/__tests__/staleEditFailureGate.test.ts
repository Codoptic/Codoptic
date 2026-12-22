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

// Re-bench sys3b: three refused writes of services/images.js left SYNTAX_ERROR entries; the model then wrote the file
// through the shell, where it parsed, and every attempt_completion after that was refused against the old entries.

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

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-stale-gate-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('completion with an edit failure the run never cleared', () => {
  it('is held at most twice with no edit in between, then goes through', async () => {
    await writeFile(path.join(tmpDir, 'images.js'), 'module.exports = {};\n', 'utf8');
    const done = turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { summary: 'Built the module.', success: false } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => (call++ < 6 ? done : turn({ stopReason: 'end_turn', text: 'stop' })));
    const ctx = {
      root: tmpDir, runId: 'run-gate', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      editFailures: new Map([['images.js', [{ code: 'SYNTAX_ERROR', message: "',' expected.", line: 339, at: Date.now() }]]]),
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: build images.js');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 20), task: 'build images.js', requireCompletionCall: true });
    const refusals = loop.messages.flatMap((message) => message.toolResults ?? []).filter((item) => /edit_file failed on these files/.test(item.content));
    expect(refusals).toHaveLength(2);
    expect(call).toBe(3);
    expect(result.summary).toContain('Built the module.');
  });
});
