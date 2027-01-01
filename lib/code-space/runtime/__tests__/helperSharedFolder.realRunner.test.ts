import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';
import { readOnlyShellAvailable, resetSandboxProbes } from '../sandboxRuntime';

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
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };

/**
 * The same shared-folder case with the real runner: the project's `npm test` is `node --test`, and the test files are real node:test
 * files, so the failure lines are the ones node prints. A helper that still writes a failing test file is another helper's failure,
 * not this helper's, and a failure in its own file is still its own.
 */
const REAL_TEST = (name: string, expected: number, actual: number) =>
  `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from './${name}.mjs';\n\ntest('${name} value', () => {\n  assert.equal(value, ${expected});\n});\n// actual ${actual}\n`;

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}
function finish(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}
function create(files: Array<{ path: string; content: string }>): AssistantTurn {
  return turn({ toolCalls: [{ id: `c-${files.map((f) => f.path).join('-')}`, name: 'create_files', input: { files: files.map((f) => ({ ...f, reason: 'test' })) } }] });
}
function shell(command: string): AssistantTurn {
  return turn({ toolCalls: [{ id: `sh-${command}`, name: 'run_command', input: { command } }] });
}
function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpDir: string;
let runners: SubagentRunner[] = [];
const sandboxBefore = process.env.CODE_SPACE_SANDBOX;

beforeEach(async () => {
  process.env.CODE_SPACE_SANDBOX = 'on';
  resetSandboxProbes();
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-shared-real-'));
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'shared', private: true, type: 'module', scripts: { test: 'node --test' } }));
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (sandboxBefore === undefined) delete process.env.CODE_SPACE_SANDBOX;
  else process.env.CODE_SPACE_SANDBOX = sandboxBefore;
  resetSandboxProbes();
  await rm(tmpDir, { recursive: true, force: true });
});

function parentFor(runId: string): CodeAgentContext {
  return {
    root: tmpDir,
    runId,
    projectId: 'proj-1',
    sessionId: `sess-${runId}`,
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

function runnerFor(runId: string): SubagentRunner {
  const runner = new SubagentRunner(parentFor(runId), SESSION, 'demo');
  runners.push(runner);
  return runner;
}

// Only there does a helper that owns files get a shell for its checks; the sandbox is off under the test runner, so it is asked as if on.
describe.runIf(readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' }))("a helper's real npm test in a folder another helper is writing in", () => {
  it("is not sent back for another helper's failing node --test file, and its footer names that file's owner", async () => {
    const release = gate();
    let aFirstSummaryRefused = false;
    let aTurns = 0;
    let bTurns = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HELPER-B')) {
        bTurns += 1;
        if (bTurns === 1) return create([{ path: 'b.mjs', content: 'export const value = 1;\n' }, { path: 'b.test.mjs', content: REAL_TEST('b', 2, 1) }]);
        await release.wait;
        return finish('B still writing its module');
      }
      if (marked(messages, 'HELPER-A')) {
        aTurns += 1;
        if (aTurns === 1) return create([{ path: 'a.mjs', content: 'export const value = 1;\n' }, { path: 'a.test.mjs', content: REAL_TEST('a', 1, 1) }]);
        if (aTurns === 2) return shell('npm test');
        if (aTurns === 3) return shell('npm test -- a.test.mjs');
        if (aTurns === 4) return finish('a.mjs and its test are done');
        aFirstSummaryRefused = true;
        return finish('A retried after a refusal');
      }
      throw new Error('unexpected model call');
    });

    const bRunner = runnerFor('run-b');
    await bRunner.spawn({ role: 'implementer', task: 'HELPER-B write b.mjs and its test', ownedFiles: ['b.mjs', 'b.test.mjs'], background: true });
    for (let i = 0; i < 100 && !(await readFile(path.join(tmpDir, 'b.test.mjs'), 'utf8').catch(() => '')); i += 1) await sleep(20);

    const aRunner = runnerFor('run-a');
    await aRunner.spawn({ role: 'implementer', task: 'HELPER-A write a.mjs and its test', ownedFiles: ['a.mjs', 'a.test.mjs'], background: true });
    const aDone = await aRunner.wait(undefined, { mode: 'all', timeoutMs: 60_000 });
    release.open();
    await bRunner.wait(undefined, { mode: 'all', timeoutMs: 30_000 });

    expect(aFirstSummaryRefused).toBe(false);
    expect(aDone.text).toContain('a.mjs and its test are done');
    expect(aDone.text).toContain("Check failed in another helper's files: npm test.");
    expect(aDone.text).toContain('Check passed: npm test -- a.test.mjs.');
    expect(aDone.text).not.toContain('Check failed: npm test.');
  }, 120_000);

  it('sends it back when its own node --test file fails too', async () => {
    const release = gate();
    let aRefusedOnce = false;
    let aTurns = 0;
    let bTurns = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HELPER-B')) {
        bTurns += 1;
        if (bTurns === 1) return create([{ path: 'b.mjs', content: 'export const value = 1;\n' }, { path: 'b.test.mjs', content: REAL_TEST('b', 2, 1) }]);
        await release.wait;
        return finish('B still writing its module');
      }
      if (marked(messages, 'HELPER-A')) {
        aTurns += 1;
        if (aTurns === 1) return create([{ path: 'a.mjs', content: 'export const value = 1;\n' }, { path: 'a.test.mjs', content: REAL_TEST('a', 2, 1) }]);
        if (aTurns === 2) return shell('npm test');
        if (aTurns === 3) return finish('a is done');
        aRefusedOnce = true;
        return finish('A stopped after its own failing test was counted');
      }
      throw new Error('unexpected model call');
    });

    const bRunner = runnerFor('run-b');
    await bRunner.spawn({ role: 'implementer', task: 'HELPER-B write b.mjs and its test', ownedFiles: ['b.mjs', 'b.test.mjs'], background: true });
    for (let i = 0; i < 100 && !(await readFile(path.join(tmpDir, 'b.test.mjs'), 'utf8').catch(() => '')); i += 1) await sleep(20);

    const aRunner = runnerFor('run-a');
    await aRunner.spawn({ role: 'implementer', task: 'HELPER-A write a.mjs and its test', ownedFiles: ['a.mjs', 'a.test.mjs'], background: true });
    const aDone = await aRunner.wait(undefined, { mode: 'all', timeoutMs: 60_000 });
    release.open();
    await bRunner.wait(undefined, { mode: 'all', timeoutMs: 30_000 });

    expect(aRefusedOnce).toBe(true);
    expect(aDone.text).toContain('Check failed: npm test.');
    expect(aDone.text).not.toContain("Check failed in another helper's files");
  }, 120_000);
});
