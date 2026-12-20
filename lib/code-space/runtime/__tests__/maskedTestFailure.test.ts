import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { testsFailedInOutput } from '../checkCommands';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Live probe P40 (rerun 1, attempt 2): `npm run test 2>&1 | tail -40` exited 0 although one test failed, because the pipe reports the
// exit code of `tail`. The answer then said "npm run test exits 0". A test run whose own output reports failures is not a check that
// passed, whatever the exit code says, and the model is told why the exit code reads 0.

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

describe('testsFailedInOutput', () => {
  it.each([
    ['node --test', '✖ loyalty tier pricing (0.3ms)\nℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ cancelled 0\n'],
    ['node --test, summary cut off by tail', '✖ failing tests:\n\ntest at a.test.mjs:3:1\n✖ fails (0.476334ms)\n  AssertionError [ERR_ASSERTION]: 1 !== 2\n'],
    ['node --test, one failed line', '✔ ok (0.2ms)\n✖ loyalty tier pricing (0.293792ms)\n'],
    ['tap', '# tests 3\n# pass 2\n# fail 1\n'],
    ['vitest', ' Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 4 passed (5)'],
    ['jest', 'Tests:       2 failed, 8 passed, 10 total'],
    ['pytest', '=== 1 failed, 4 passed in 0.12s ==='],
    ['mocha', '  3 passing (9ms)\n  1 failing\n'],
    ['unittest', 'Ran 4 tests in 0.002s\n\nFAILED (failures=1)'],
    ['go', '--- FAIL: TestX (0.00s)\nFAIL\nFAIL\texample.com/x\t0.003s'],
    ['cargo', 'test result: FAILED. 2 passed; 1 failed; 0 ignored'],
  ])('sees a failure in %s output', (_name, output) => {
    expect(testsFailedInOutput(output)).toBe(true);
  });

  it('does not fire for a run that failed nothing, or for prose that mentions failing', () => {
    expect(testsFailedInOutput('ℹ tests 3\nℹ pass 3\nℹ fail 0\n')).toBe(false);
    expect(testsFailedInOutput('# tests 3\n# pass 3\n# fail 0\n')).toBe(false);
    expect(testsFailedInOutput(' Tests  5 passed (5)')).toBe(false);
    expect(testsFailedInOutput('  12 passing (30ms)\n  0 failing')).toBe(false);
    expect(testsFailedInOutput('Ran 3 tests in 0.001s\n\nOK')).toBe(false);
    expect(testsFailedInOutput('the page shows a failed login banner when the test user fails')).toBe(false);
    expect(testsFailedInOutput('✔ all good (0.2ms)\nℹ pass 1\n')).toBe(false);
    expect(testsFailedInOutput('✖ 3 problems (3 errors, 0 warnings)')).toBe(false);
    expect(testsFailedInOutput('')).toBe(false);
  });
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-masked-fail-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function runPiped(testBody: string): Promise<{ ctx: CodeAgentContext; loop: CodeAgentLoop }> {
  await writeFile(path.join(tmpDir, 'a.test.mjs'), `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\n${testBody}\n`, 'utf8');
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }), 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call === 1) return turn({ toolCalls: [{ id: 't1', name: 'run_command', input: { command: 'node --test 2>&1 | tail -20', description: 'Run the tests' } }] });
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
  });
  const ctx = {
    root: tmpDir, runId: 'run-masked', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: check it');
  await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'check it' });
  return { ctx, loop };
}

const toolText = (loop: CodeAgentLoop): string =>
  loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((result) => result.content).join('\n');

describe('a test run behind a pipe', () => {
  it('is not a passed check when its output reports a failure, and the result says why the exit code reads 0', async () => {
    const { ctx, loop } = await runPiped("it('fails', () => assert.equal(1, 2));");
    expect(ctx.passedChecks ?? []).toEqual([]);
    expect(toolText(loop)).toMatch(/exited 0, but its output reports failing tests/);
    expect(toolText(loop)).toMatch(/pipe/i);
  });

  it('is a passed check, with no note, when the tests pass', async () => {
    const { ctx, loop } = await runPiped("it('works', () => assert.equal(1, 1));");
    expect(ctx.passedChecks).toEqual(['node --test 2>&1 | tail -20']);
    expect(toolText(loop)).not.toMatch(/reports failing tests/);
  });
});
