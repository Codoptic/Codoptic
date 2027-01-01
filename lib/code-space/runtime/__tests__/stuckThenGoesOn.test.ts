// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});
const mockedTurn = vi.mocked(chatTurnWithTools);

let root: string;
beforeEach(async () => {
  mockedTurn.mockReset();
  root = await mkdtemp(path.join(os.tmpdir(), 'stuck-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// A goal keeps one loop for all its attempts. Once the repeat guard had ended one of them, it ended each later one at its first call.
it('an attempt that ended as stuck does not end the next one at its first call', async () => {
  const ctx = {
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const call = (n: number, name: string, input: Record<string, unknown>) => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `c${n}`, name, input }] }) as AssistantTurn;
  let n = 0;
  mockedTurn.mockImplementation(async () => call((n += 1), 'run_command', { command: 'echo same' }));
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Make it work', undefined);
  const opts = () => ({ session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(40, 40) }) as never;
  expect((await loop.run(ctx, opts())).stopReason).toBe('stuck');

  let next = 0;
  mockedTurn.mockImplementation(async () => {
    next += 1;
    if (next === 1) return call(100, 'run_command', { command: 'echo another way' });
    return call(100 + next, 'attempt_completion', { summary: 'Found another way.', completedOriginalRequest: true });
  });
  const again = await loop.continueWith('Not met yet: try another way.', ctx, opts());
  expect(again.stopReason).toBe('completed');
  expect(again.summary).toContain('Found another way');

  // The command it was stopped for is still refused: only the count of refusals begins again.
  mockedTurn.mockImplementation(async () => call((n += 1), 'run_command', { command: 'echo same' }));
  expect((await loop.continueWith('And again.', ctx, opts())).stopReason).toBe('stuck');
});
