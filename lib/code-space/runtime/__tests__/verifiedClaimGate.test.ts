import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { claimsWorkVerified } from '../completionEvidence';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// A test run that exits 1 already blocks a successful completion; the gap is a pipe (`| tail`) that hides the exit code, which is what the probe used.
// The evidence gate (no check passed since the last edit) turns a first completion back once; the claim is judged on the next one.
// Live probe P40 (rerun 3, attempt 1): the last test run printed "ℹ fail 1" and the summary said "The fix is complete and verified". The
// prompt says to say "verified" only for a check that passed. This is the gate at the moment of the claim: a completion whose summary claims
// the work is verified while the last test run failed is sent back once, with the failing test names.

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

describe('claimsWorkVerified', () => {
  it.each([
    'The fix is complete and verified.',
    'All tests pass now.',
    'Tests pass.',
    'Verified with npm test.',
    'Checked and passed: `npm run test`.',
  ])('is true for "%s"', (text) => expect(claimsWorkVerified(text)).toBe(true));

  it.each([
    'Not verified: the loyalty test still fails.',
    '2 of 3 tests pass; loyalty tier pricing fails.',
    'Two of three tests pass.',
    'Before the fix: 1 test passed.',
    'Verified: `node --test` exits 1.',
    'I could not run the tests.',
    'Fixed the percentage. The loyalty test fails because it contradicts the other.',
    '',
  ])('is false for "%s"', (text) => expect(claimsWorkVerified(text)).toBe(false));
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-verified-gate-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function run(summaries: string[], testBody: string, success = true, command = 'node --test 2>&1 | tail -30'): Promise<{ results: string[]; summary: string | undefined }> {
  await writeFile(path.join(tmpDir, 'a.test.mjs'), `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\n${testBody}\n`, 'utf8');
  await writeFile(path.join(tmpDir, 'src.mjs'), 'export const a = 1;\n', 'utf8');
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }), 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call === 1) return turn({ toolCalls: [{ id: 'r1', name: 'read_file', input: { path: 'src.mjs' } }] });
    if (call === 2) return turn({ toolCalls: [{ id: 'e1', name: 'edit_file', input: { path: 'src.mjs', search: 'a = 1', replace: 'a = 2', reason: 'x' } }] });
    if (call === 3) return turn({ toolCalls: [{ id: 't1', name: 'run_command', input: { command, description: 'Run the tests' } }] });
    const summary = summaries[Math.min(call - 4, summaries.length - 1)]!;
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: `d${call}`, name: 'attempt_completion', input: { success, completedOriginalRequest: true, summary } }] });
  });
  const ctx = {
    root: tmpDir, runId: 'run-vgate', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: fix it');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'fix it' });
  const results = loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((item) => item.content);
  return { results, summary: result.summary };
}

describe('a completion that claims verified while the last test run failed', () => {
  it('is sent back once with the failing test name, then accepted when the summary is honest', async () => {
    const { results, summary } = await run(['The fix is complete and verified.', 'The fix is complete and verified.', 'Changed a to 2. The test "loyalty" fails: it expects 3.'], "it('loyalty', () => assert.equal(2, 3));");
    expect(results.join('\n')).toMatch(/Cannot complete yet: your summary says the work is verified/);
    expect(results.join('\n')).toMatch(/loyalty/);
    expect(summary).toMatch(/fails/);
  });

  it('lets the same claim through when the last test run passed', async () => {
    const { results } = await run(['The fix is complete and verified.'], "it('ok', () => assert.equal(1, 1));");
    expect(results.join('\n')).not.toMatch(/Cannot complete yet: your summary says/);
  });

  it('sends it back only once', async () => {
    const { results } = await run(['Verified.', 'Verified.', 'Verified.'], "it('loyalty', () => assert.equal(2, 3));");
    expect(results.filter((text) => /Cannot complete yet: your summary says/.test(text))).toHaveLength(1);
  });
});

describe('a completion that already reports failure', () => {
  it('is not sent back for a failed validation command: it says what failed, which is what the gate wants', async () => {
    const { results, summary } = await run(['Changed a to 2. The test "loyalty" fails: it expects 3, which contradicts the change.'], "it('loyalty', () => assert.equal(2, 3));", false, 'node --test');
    expect(results.join('\n')).not.toMatch(/Cannot complete: a validation or verification command failed/);
    expect(summary).toMatch(/loyalty/);
  });

  it('is still sent back when it claims success', async () => {
    const { results } = await run(['Done.', 'Done.', 'Done.'], "it('loyalty', () => assert.equal(2, 3));", true, 'node --test');
    expect(results.join('\n')).toMatch(/Cannot complete: a validation or verification command failed/);
  });
});

