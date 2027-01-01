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
 * A project whose `npm test` runs every *.test.mjs file and prints vitest-shaped lines. A file that still holds the marker
 * BROKEN fails, as a test does while its author is still writing the module it tests.
 */
const RUNNER_SCRIPT = `import { readdirSync, readFileSync } from 'node:fs';
const only = process.argv.slice(2);
const files = readdirSync('.').filter((f) => f.endsWith('.test.mjs') && (only.length === 0 || only.includes(f))).sort();
let failed = 0;
let passed = 0;
for (const file of files) {
  if (readFileSync(file, 'utf8').includes('BROKEN')) {
    failed += 1;
    console.log('FAIL  ' + file + ' > suite > still being written');
  } else {
    passed += 1;
    console.log('PASS  ' + file);
  }
}
if (failed) console.log(' Test Files  ' + failed + ' failed | ' + passed + ' passed (' + (failed + passed) + ')');
console.log('Tests  ' + failed + ' failed | ' + passed + ' passed (' + (failed + passed) + ')');
process.exit(failed ? 1 : 0);
`;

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
  // A helper that owns files checks them with a shell only where the system can hold the project read-only.
  process.env.CODE_SPACE_SANDBOX = 'on';
  resetSandboxProbes();
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-shared-folder-'));
  await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'shared', private: true, scripts: { test: 'node run-tests.mjs' } }));
  await writeFile(path.join(tmpDir, 'run-tests.mjs'), RUNNER_SCRIPT);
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
describe.runIf(readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' }))("a helper's check in a folder another helper is writing in", () => {
  it("does not hold a finished helper to another helper's failing test, and does not count that failure against it", async () => {
    const release = gate();
    let bTurns = 0;
    let aTurns = 0;
    let aFirstSummaryRefused = false;
    let aBriefSaysOwnTests = false;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HELPER-B')) {
        bTurns += 1;
        if (bTurns === 1) return create([{ path: 'b.mjs', content: 'export const b = 1;\n' }, { path: 'b.test.mjs', content: '// BROKEN: expects 2\n' }]);
        await release.wait;
        return finish('B still writing its module');
      }
      if (marked(messages, 'HELPER-A')) {
        aTurns += 1;
        if (aTurns === 1) {
          aBriefSaysOwnTests = marked(messages, 'not the whole suite');
          return create([{ path: 'a.mjs', content: 'export const a = 1;\n' }, { path: 'a.test.mjs', content: '// a passes\n' }]);
        }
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
    for (let i = 0; i < 50 && !(await readFile(path.join(tmpDir, 'b.test.mjs'), 'utf8').catch(() => '')); i += 1) await sleep(20);

    const aRunner = runnerFor('run-a');
    await aRunner.spawn({ role: 'implementer', task: 'HELPER-A write a.mjs and its test', ownedFiles: ['a.mjs', 'a.test.mjs'], background: true });
    const aDone = await aRunner.wait(undefined, { mode: 'all', timeoutMs: 10_000 });
    release.open();
    await bRunner.wait(undefined, { mode: 'all', timeoutMs: 10_000 });

    // A's whole-suite run failed only in B's file: A is not turned back for it, and its footer names that failure as B's. A's own
    // test file passed, and that is the check A reports.
    expect(aFirstSummaryRefused).toBe(false);
    expect(aBriefSaysOwnTests).toBe(true);
    expect(aDone.text).toContain('a.mjs and its test are done');
    expect(aDone.text).toContain("Check failed in another helper's files: npm test.");
    expect(aDone.text).toContain('Check passed: npm test -- a.test.mjs.');
    expect(aDone.text).not.toContain('Check failed: npm test.');
  });

  it("excuses nothing once the other helper has finished: its failing test is this helper's check again", async () => {
    let bTurns = 0;
    let aTurns = 0;
    let aFirstSummaryRefused = false;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HELPER-B')) {
        bTurns += 1;
        if (bTurns === 1) return create([{ path: 'b.mjs', content: 'export const b = 1;\n' }, { path: 'b.test.mjs', content: '// BROKEN: expects 2\n' }]);
        return finish('B stopped at its broken test');
      }
      if (marked(messages, 'HELPER-A')) {
        aTurns += 1;
        if (aTurns === 1) return create([{ path: 'a.mjs', content: 'export const a = 1;\n' }, { path: 'a.test.mjs', content: '// a passes\n' }]);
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
    await bRunner.wait(undefined, { mode: 'all', timeoutMs: 10_000 });

    const aRunner = runnerFor('run-a');
    await aRunner.spawn({ role: 'implementer', task: 'HELPER-A write a.mjs and its test', ownedFiles: ['a.mjs', 'a.test.mjs'], background: true });
    const aDone = await aRunner.wait(undefined, { mode: 'all', timeoutMs: 10_000 });

    // B has ended, so its claim is gone: the same failing test is A's check, and A's finish is held for it.
    expect(aFirstSummaryRefused).toBe(true);
    expect(aDone.text).toContain('Check failed: npm test.');
    expect(aDone.text).not.toContain("another helper's files");
  });
});
