import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relatedTestsLine } from '../testSelection';
import { aloneCommand, failingTestFiles, timedOutTestNames } from '../flakyTests';
import { ValidationRunner } from '../validationRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import type { TerminalCommand } from '../terminalPolicy';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// During a run, a direct test runner is narrowed to the tests related to the changed files; a failed test is run again alone and
// reported as unsteady when it then passes (harness gap 10).

describe('relatedTestsLine', () => {
  it('narrows a bare vitest run to the related tests and keeps the pipe', () => {
    expect(relatedTestsLine('npx vitest run 2>&1 | tail -40', ['src/a.ts', 'README.md'])).toBe(
      "npx vitest related --run --passWithNoTests 'src/a.ts' 2>&1 | tail -40",
    );
  });

  it('narrows jest with --findRelatedTests and keeps its flags', () => {
    expect(relatedTestsLine('npx jest --silent', ['src/a.tsx'])).toBe("npx jest --findRelatedTests --passWithNoTests --silent 'src/a.tsx'");
  });

  it('leaves alone what names its own files, a script, or nothing to narrow by', () => {
    expect(relatedTestsLine('npx vitest run src/a.test.ts', ['src/a.ts'])).toBeNull();
    expect(relatedTestsLine('npm test', ['src/a.ts'])).toBeNull();
    expect(relatedTestsLine('npx vitest run', ['README.md'])).toBeNull();
    expect(relatedTestsLine('npx vitest run -t "one two"', ['src/a.ts'])).toBeNull();
  });

  it('runs the whole suite when imports cannot tell which tests a change reaches, and for coverage', () => {
    expect(relatedTestsLine('npx vitest run', ['src/a.ts', 'fixtures/one.json'])).toBeNull();
    expect(relatedTestsLine('npx vitest run', ['src/a.ts', 'vitest.config.ts'])).toBeNull();
    expect(relatedTestsLine('npx vitest run --coverage', ['src/a.ts'])).toBeNull();
  });
});

describe('failed tests', () => {
  const VITEST = ' FAIL  src/a.test.ts > parser > reads one\nAssertionError: expected 1 to be 2\n';
  it('names the failing test files from vitest, jest and pytest output', () => {
    expect(failingTestFiles(VITEST)).toEqual(['src/a.test.ts']);
    expect(failingTestFiles('FAIL src/b.test.js\n')).toEqual(['src/b.test.js']);
    expect(failingTestFiles('FAILED tests/test_x.py::test_one - assert 1 == 2\n')).toEqual(['tests/test_x.py']);
  });

  it('names the tests that hit their time limit', () => {
    expect(timedOutTestNames(` FAIL  src/a.test.ts > parser > slow\nError: Test timed out in 5000ms.\n`)).toEqual(['parser > slow']);
  });

  it('re-runs only through an npm script or pytest, and never through an unknown runner', () => {
    const npm: TerminalCommand = { kind: 'test', command: 'npm', args: ['run', 'test'], cwd: '/p', reason: 'r', timeoutMs: 1 };
    expect(aloneCommand(npm, ['src/a.test.ts'])?.args).toEqual(['run', 'test', '--', 'src/a.test.ts']);
    expect(aloneCommand({ ...npm, command: 'go', args: ['test', './...'] }, ['x_test.go'])).toBeNull();
  });
});

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(() => {
  root = mkdtempSync(path.join(process.cwd(), '.tmp-testselection-'));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 1;\n');
  state = mkdtempSync(path.join(os.tmpdir(), 'testselection-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

const testCommand: TerminalCommand = { kind: 'test', command: 'npm', args: ['run', 'test'], cwd: '', reason: 'r', timeoutMs: 60_000 };

function scripted(...results: Array<Partial<{ status: string; output: string; timedOut: boolean }>>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runStreaming = vi.fn(async (command: TerminalCommand) => {
    calls.push({ command: command.command, args: command.args });
    const next = results.shift() ?? { status: 'passed', output: ' Tests  1 passed (1)\n' };
    return { command: command.command, status: 'passed', output: '', durationMs: 1, exitCode: 0, ...next } as never;
  });
  return { runStreaming, calls };
}

describe('a failed test is run alone', () => {
  it('reports it unsteady when it passes alone, and not as a regression', async () => {
    const term = scripted({ status: 'failed', output: VITEST_FAIL, exitCode: 1 } as never, { status: 'passed', output: ' Tests  1 passed (1)\n' });
    const runner = new ValidationRunner(term as never);
    const [result] = await runner.runValidationCommands(root, 'run-u', [testCommand]);
    expect(term.runStreaming).toHaveBeenCalledTimes(3);
    expect(term.calls[2]!.args).toEqual(['run', 'test']);
    expect(term.calls[1]!.args).toEqual(['run', 'test', '--', 'src/a.test.ts']);
    expect(result!.status).toBe('passed');
    expect(result!.output).toContain('Unsteady: src/a.test.ts failed once, then passed alone and in a second whole run');
  });

  it('keeps the failure of a test that passes alone and fails with the others again', async () => {
    const term = scripted({ status: 'failed', output: VITEST_FAIL }, { status: 'passed', output: ' Tests  1 passed (1)\n' }, { status: 'failed', output: VITEST_FAIL });
    const [result] = await new ValidationRunner(term as never).runValidationCommands(root, 'run-o', [testCommand]);
    expect(result!.status).toBe('failed');
    expect(result!.output).toContain('the tests affect each other');
  });

  it('keeps the failure when it still fails alone, and does not re-run a run that hit its time limit', async () => {
    const still = scripted({ status: 'failed', output: VITEST_FAIL }, { status: 'failed', output: VITEST_FAIL });
    const [failed] = await new ValidationRunner(still as never).runValidationCommands(root, 'run-s', [testCommand]);
    expect(failed!.status).toBe('failed');
    expect(failed!.output).toContain('Run alone again: still failing');

    const hung = scripted({ status: 'failed', timedOut: true, output: ' FAIL  src/a.test.ts > parser > slow\nError: Test timed out in 5000ms.\n' });
    const [timed] = await new ValidationRunner(hung as never).runValidationCommands(root, 'run-h', [testCommand]);
    expect(hung.runStreaming).toHaveBeenCalledTimes(1);
    expect(timed!.output).toContain('Hung until the time limit: parser > slow');
  });
});

const VITEST_FAIL = ' FAIL  src/a.test.ts > parser > reads one\nAssertionError: expected 1 to be 2\n';

describe('run_command narrows a direct runner during a run', () => {
  it('runs the related tests, and the command as written when force is set', async () => {
    const term = scripted();
    const ctx = {
      root,
      runId: 'run-narrow',
      projectId: 'proj',
      sessionId: 'sess',
      autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => undefined,
      emitRuntime: async () => {},
      ledger: new Map([['src/a.ts', { afterContent: 'export const a = 2;\n', beforeContent: 'export const a = 1;\n', existedBefore: true }]]),
      proposedFiles: new Set(),
      proposedLedger: new Map(),
      editFailures: new Map(),
      readFiles: new Set(),
      artifacts: new Map(),
      checkpoints: [],
      registry: createDefaultToolRegistry(),
      permission: new PermissionManager(),
      terminal: term,
    } as unknown as CodeAgentContext;
    const executor = new ToolExecutor();
    const narrowed = await executor.execute({ id: 'n1', name: 'run_command', input: { command: 'npx vitest run' } }, ctx);
    expect(term.calls[0]!.args.join(' ')).toContain('vitest related --run --passWithNoTests');
    expect(narrowed.content).toContain('ran only the tests related to the changed files');

    await executor.execute({ id: 'n2', name: 'run_command', input: { command: 'npx vitest run', force: true } }, ctx);
    expect(term.calls[1]!.args.join(' ')).not.toContain('related');
  });
});
