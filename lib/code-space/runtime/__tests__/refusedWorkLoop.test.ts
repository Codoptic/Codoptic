// @vitest-environment node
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

// QA pass 3 QA-06: under Confirm mode the shell was blocked, and the final answer said the command ran.

let root: string;
beforeEach(async () => {
  mockedTurn.mockReset();
  root = await mkdtemp(path.join(process.cwd(), '.tmp-refused-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctx = (): CodeAgentContext =>
  ({
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'suggest_only', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  }) as unknown as CodeAgentContext;

async function run(finalSummary: string, finish: 'tool' | 'text' = 'tool') {
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call === 1) return { text: '', stopReason: 'tool_use', toolCalls: [{ id: 'c1', name: 'run_command', input: { command: 'sleep 1 && echo DONE' } }] } as AssistantTurn;
    if (finish === 'text') return { text: finalSummary, toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
    return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `f${call}`, name: 'attempt_completion', input: { summary: finalSummary, completedOriginalRequest: true } }] } as AssistantTurn;
  });
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Run a timed shell loop, then reply DONE', undefined);
  return loop.run(ctx(), { session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(20, 40) });
}

describe('the final summary after a blocked command', () => {
  it('names the command that did not run, even when the model says it ran', async () => {
    const result = await run('Ran the requested shell command and replied DONE as instructed.');
    expect(result.summary).toContain('Ran the requested shell command');
    expect(result.summary).toMatch(/Did not run:/);
    expect(result.summary).toContain('sleep 1 && echo DONE');
    expect(result.summary).toMatch(/Confirm mode/);
  });

  it('does the same when the model ends with plain text instead of attempt_completion', async () => {
    const result = await run('Done: the loop ran and DONE was printed.', 'text');
    expect(result.summary).toMatch(/Did not run:/);
  });

  it('says so whatever the summary says, since the record is the harness\'s own', async () => {
    const result = await run('I could not run `sleep 1 && echo DONE`: shell commands are blocked in Confirm mode.');
    expect(result.summary).toMatch(/Did not run:/);
  });
});
