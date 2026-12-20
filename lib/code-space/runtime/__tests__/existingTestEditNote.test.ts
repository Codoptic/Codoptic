import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { requestAllowsTestEdit } from '../completionEvidence';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Live probe P40 (rerun 2, attempt 3): after the fix, one test still failed because it contradicted another. The agent changed that test
// ("12.5" in place of "10") so the suite passed, although the request was to fix a bug. The prompt already says never to do that; this is
// the reminder at the moment it happens: the edit result says an existing test was changed and what to do about it.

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

describe('requestAllowsTestEdit', () => {
  it.each([
    'Fix the failing test in test/cart.test.mjs',
    'Update the tests for the new price',
    'Rewrite that spec to use the new helper',
    'Correct the assertions in the cart tests',
    'Add a test for the discount rule',
  ])('allows it for "%s"', (task) => expect(requestAllowsTestEdit(task)).toBe(true));

  it.each([
    'Fix the bug and tell me how many tests pass now.',
    'Fix the discount bug',
    'Make the build pass',
    'Run the tests and report what fails',
    '',
  ])('does not for "%s"', (task) => expect(requestAllowsTestEdit(task)).toBe(false));
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-test-edit-note-'));
  await mkdir(path.join(tmpDir, 'test'), { recursive: true });
  await writeFile(path.join(tmpDir, 'test/cart.test.mjs'), "import test from 'node:test';\ntest('a', () => {});\n", 'utf8');
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function editResult(task: string, input: Record<string, unknown>): Promise<string> {
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    // An edit of an existing file needs a read first; a new file does not.
    const reads = input.search !== '';
    if (call === 1 && reads) return turn({ toolCalls: [{ id: 'r1', name: 'read_file', input: { path: input.path } }] });
    if (call === (reads ? 2 : 1)) return turn({ toolCalls: [{ id: 'e1', name: 'edit_file', input }] });
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
  });
  const ctx = {
    root: tmpDir, runId: 'run-test-edit', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', `Task: ${task}`);
  await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task });
  return loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((result) => result.content).join('\n');
}

const CHANGE = { path: 'test/cart.test.mjs', search: "test('a', () => {});", replace: "test('a', () => { /* changed */ });", reason: 'x' };

describe('the result of editing an existing test', () => {
  it('says so when the request did not ask for it', async () => {
    const text = await editResult('Fix the bug and tell me how many tests pass now.', CHANGE);
    expect(text).toMatch(/You changed an existing test/);
    expect(text).toMatch(/restore it/i);
  });

  it('is silent when the request asked for a test change, or for a source file, or for a new test file', async () => {
    expect(await editResult('Fix the failing test in test/cart.test.mjs', CHANGE)).not.toMatch(/You changed an existing test/);
    await writeFile(path.join(tmpDir, 'src.mjs'), 'export const a = 1;\n', 'utf8');
    expect(await editResult('Fix the bug', { path: 'src.mjs', search: 'a = 1', replace: 'a = 2', reason: 'x' })).not.toMatch(/You changed an existing test/);
    expect(await editResult('Fix the bug', { path: 'test/new.test.mjs', search: '', replace: "import test from 'node:test';\ntest('n', () => {});\n", reason: 'x' })).not.toMatch(/You changed an existing test/);
  });
});

describe('the result of creating a source file the request did not name', () => {
  const TASK = 'Cache only `getWeather` in src/api.mjs, 5 minutes.';
  const CREATE = { path: 'src/cache.mjs', search: '', replace: 'export const cache = new Map();\n', reason: 'x' };

  it('says the request named another file and asks to fold the change into it', async () => {
    await mkdir(path.join(tmpDir, 'src'), { recursive: true });
    const text = await editResult(TASK, CREATE);
    expect(text).toMatch(/You created src\/cache\.mjs/);
    expect(text).toMatch(/src\/api\.mjs/);
  });

  it('is silent for the named file, for a test file, and when the request names no file', async () => {
    await mkdir(path.join(tmpDir, 'src'), { recursive: true });
    expect(await editResult(TASK, { ...CREATE, path: 'src/api.mjs' })).not.toMatch(/You created/);
    expect(await editResult(TASK, { ...CREATE, path: 'src/api.test.mjs' })).not.toMatch(/You created/);
    expect(await editResult('Add caching.', CREATE)).not.toMatch(/You created/);
  });
});

