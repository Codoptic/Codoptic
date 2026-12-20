import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

// Live probe P07 (rerun 1): "Checked and passed: npm run test" was reported for a run whose output read "tests 0". A test command that
// found nothing to run is not a check that passed, so it is not added to the run's passed checks; one that ran a test is.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-zero-tests-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function runWith(files: Record<string, string>): Promise<CodeAgentContext> {
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(tmpDir, name), content, 'utf8');
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }), 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call === 1) return turn({ toolCalls: [{ id: 't1', name: 'run_command', input: { command: 'node --test', description: 'Run the tests' } }] });
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
  });
  const ctx = {
    root: tmpDir, runId: 'run-zero', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: check it');
  await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'check it' });
  return ctx;
}

describe('passed checks', () => {
  it('does not include a test command that ran no tests', async () => {
    const ctx = await runWith({ 'notes.txt': 'no tests here' });
    expect(ctx.passedChecks ?? []).toEqual([]);
  });

  it('includes a test command that ran a test', async () => {
    const ctx = await runWith({ 'a.test.mjs': "import { it } from 'node:test'; it('works', () => {});" });
    expect(ctx.passedChecks).toEqual(['node --test']);
  });
});
