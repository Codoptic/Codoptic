import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { readOnlyShellAvailable, resetSandboxProbes } from '../sandboxRuntime';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { endedOutcome } from '../team/teamCard';
import { alreadyRead } from './alreadyRead';

// What the main agent is told about a helper's checks, through the real runner and real commands. A helper that owns files, and a
// reviewer, run commands with the project read-only, and those results carry `recoverable` when they pass too. It was read as an error:
// each such helper whose tests passed was reported as "Check failed" and "Not verified" (found in a real run on 2 Jan 2027; the tests
// before it used events written by hand, without that flag).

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
const RUN = 'run-checks';
let tmpDir: string;
let stateDir: string;
let runner: SubagentRunner | undefined;
const sandboxBefore = process.env.CODE_SPACE_SANDBOX;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'helper-checks-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'helper-checks-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  process.env.CODE_SPACE_SANDBOX = 'on';
  resetSandboxProbes();
  mockedTurn.mockReset();
});
afterEach(async () => {
  runner?.dispose();
  runner = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  if (sandboxBefore === undefined) delete process.env.CODE_SPACE_SANDBOX; else process.env.CODE_SPACE_SANDBOX = sandboxBefore;
  resetSandboxProbes();
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: 'sess-checks', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

const helperThatRuns = async (command: string, request: Partial<Parameters<SubagentRunner['spawn']>[0]>, onEvent: (type: string, payload: unknown) => void = () => undefined) => {
  mockedTurn
    .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'run', name: 'run_command', input: { command, description: 'Run the check' } }] }))
    .mockResolvedValue(turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Ran the check.' } }] }));
  const ctx = makeParent();
  ctx.userRequest = 'Check it.';
  ctx.emitRuntime = (async (type: string, payload: unknown) => onEvent(type, payload)) as never;
  runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', {});
  return runner.spawn({ role: 'implementer', task: 'Run the check and report.', ...request });
};
/** The last two get a shell only where the system can hold the project read-only. */
const KINDS: Array<[string, Partial<Parameters<SubagentRunner['spawn']>[0]>]> = [
  ['an ordinary helper', {}],
  ...(readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' }) ? [
    ['a helper that owns a file', { ownedFiles: ['check.js'] }],
    ['a reviewer', { role: 'critic' }],
  ] as Array<[string, Partial<Parameters<SubagentRunner['spawn']>[0]>]> : []),
];

describe('a helper\u2019s checks as the main agent reads them, through the real runner', () => {
  it.each(KINDS)('says a check passed when its command passed: %s', async (_name, request) => {
    await writeFile(path.join(tmpDir, 'check.js'), "console.log('3 passed');\n");
    const result = await helperThatRuns('node check.js', request);
    expect(result.footer).toContain('Check passed: node check.js.');
    expect(result.footer).not.toContain('failed');
  }, 30_000);

  it.each(KINDS)('still says a check failed when its command failed: %s', async (_name, request) => {
    await writeFile(path.join(tmpDir, 'check.js'), "console.log('1 passed, 2 failed'); process.exit(1);\n");
    const result = await helperThatRuns('node check.js', request);
    expect(result.footer).toContain('Check failed: node check.js.');
    expect(result.footer).toContain('Not verified: its last check failed.');
  }, 30_000);

  // The saved event is all the team card has after a restart. Its lines were joined into one, so a failed check read as "No checks ran".
  it('keeps the footer\u2019s lines in the saved event, so the team card says how it ended after a restart too', async () => {
    await writeFile(path.join(tmpDir, 'check.js'), "console.log('1 passed, 2 failed'); process.exit(1);\n");
    const seen: Array<{ type: string; payload: unknown }> = [];
    await helperThatRuns('node check.js', {}, (type, payload) => { seen.push({ type, payload }); });
    const saved = seen.find((event) => event.type === 'subagent.completed')!.payload as { footer: string };
    expect(endedOutcome(saved.footer)).toBe('Check failed: node check.js.');
  }, 30_000);
});
