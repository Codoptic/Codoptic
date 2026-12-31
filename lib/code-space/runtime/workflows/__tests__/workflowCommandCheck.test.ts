// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { commandOf, runCommandCheck, splitCommand, type CommandRun } from '../workflowCommandCheck';

// The runner is faked: no program is started. The real one is the project's TerminalRunner, reached through the same policy.
function runnerReturning(status: 'passed' | 'failed', output: string, extra: { timedOut?: boolean } = {}): { calls: number; run: CommandRun } {
  const runner = {
    calls: 0,
    async run() {
      runner.calls += 1;
      return { command: 'x', status, output, durationMs: 5, exitCode: status === 'passed' ? 0 : 1, ...extra };
    },
  };
  return runner;
}

const fake = (runner: { run: unknown }) => ({ run: (runner.run as CommandRun).bind(runner), bring: () => {} });

const base = { root: '/project', dir: '/project/copy', approved: [] as string[] };

describe('commandOf', () => {
  it('splits a plain command into a program and its arguments', () => {
    expect(commandOf('npm run test -- --run')).toMatchObject({ command: 'npm', args: ['run', 'test', '--', '--run'] });
  });

  it('refuses a command that chains, pipes or redirects, and says to use several check lines', () => {
    expect(commandOf('npm test && npm run lint')).toBeNull();
    expect(commandOf('npm test | tee out.txt')).toBeNull();
    expect(commandOf('npm test > out.txt')).toBeNull();
    expect(commandOf('   ')).toBeNull();
    const chained = splitCommand('npm test && npm run lint');
    expect(chained).toEqual({ ok: false, reason: expect.stringContaining('several check: command: lines') });
  });

  it('keeps quoted words together, without their quote marks', () => {
    expect(commandOf('npm test -- -t "two words"')).toMatchObject({ command: 'npm', args: ['test', '--', '-t', 'two words'] });
    expect(commandOf("node 'my dir/x.js'")).toMatchObject({ command: 'node', args: ['my dir/x.js'] });
    expect(commandOf('npx vitest -t "a && b"')).toMatchObject({ args: ['vitest', '-t', 'a && b'] });
  });

  it('refuses an unclosed quote with a plain reason', () => {
    expect(splitCommand('npm test -- -t "two words')).toEqual({ ok: false, reason: 'a quote is not closed' });
  });
});

describe('runCommandCheck', () => {
  it('passes when the command exits 0 and found tests', async () => {
    const runner = runnerReturning('passed', 'Test Files  2 passed (2)\n Tests  14 passed (14)');
    const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runner));
    expect(outcome.status).toBe('passed');
  });

  it('fails with the last lines of output when the command fails', async () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\n');
    const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('failed', lines)));
    expect(outcome).toMatchObject({ status: 'failed', command: 'npm test' });
    if (outcome.status === 'failed') {
      expect(outcome.lines.at(-1)).toBe('line 29');
      expect(outcome.lines.length).toBeLessThanOrEqual(20);
    }
  });

  it('does not pass a command whose only tests were skipped, in any runner wording', async () => {
    const outputs = [
      ' Test Files  1 skipped (1)\n      Tests  6 skipped (6)',
      'Tests: 6 skipped, 6 total',
      '6 skipped in 0.12s',
      '# tests 6\n# skip 6\n# pass 0',
    ];
    for (const output of outputs) {
      const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('passed', output)));
      expect(outcome.status, output).toBe('failed');
    }
  });

  it('leaves a build or migration command alone: \"skipped\" or \"pending\" from it is not a test run', async () => {
    const harmless: Array<[string, string]> = [
      ['npx tsc --noEmit', 'Compiled with 3 skipped modules'],
      ['npm run build', 'built 12 pages, 3 skipped (unchanged)'],
      ['npm run db:status', '2 pending migrations, 0 applied'],
    ];
    for (const [command, output] of harmless) {
      const outcome = await runCommandCheck({ ...base, command }, fake(runnerReturning('passed', output)));
      expect(outcome.status, command).toBe('passed');
    }
  });

  it('a test summary that only skipped fails even when the command name is not a test program', async () => {
    const outcome = await runCommandCheck({ ...base, command: 'npx vitest run' }, fake(runnerReturning('passed', 'Tests  4 skipped (4)')));
    expect(outcome.status).toBe('failed');
    const reported = await runCommandCheck({ ...base, command: 'npm run check' }, fake(runnerReturning('passed', 'Tests  4 skipped (4)')));
    expect(reported.status).toBe('failed');
  });

  it('still passes when some tests passed and others were skipped: the run did test something', async () => {
    const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('passed', 'Tests  20 passed | 6 skipped (26)')));
    expect(outcome.status).toBe('passed');
  });

  it('passes a workspace where one package has no tests and the others passed', async () => {
    const output = 'packages/a: No test files found, exiting with code 0\npackages/b: Test Files  2 passed (2)\n Tests  14 passed (14)';
    const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('passed', output)));
    expect(outcome.status).toBe('passed');
  });

  it('fails a run where no test ran at all, even when the output is otherwise empty', async () => {
    const outcome = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('passed', 'Test Files  0 passed (0)\nNo test files found')));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'no tests found' });
    const empty = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('passed', '')));
    expect(empty).toMatchObject({ status: 'failed', reason: 'no tests found' });
    const silentLint = await runCommandCheck({ ...base, command: 'npx eslint .' }, fake(runnerReturning('passed', '')));
    expect(silentLint.status).toBe('passed');
  });

  it('does not pass a command that exits 0 but finds no tests', async () => {
    const outcome = await runCommandCheck({ ...base, command: 'npx vitest run --passWithNoTests' }, fake(runnerReturning('passed', 'No test files found, exiting with code 0')));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'no tests found' });
  });

  it('asks for approval before a risky command runs', async () => {
    const runner = runnerReturning('passed', '');
    const outcome = await runCommandCheck({ ...base, command: 'npm install' }, fake(runner));
    expect(outcome).toMatchObject({ status: 'needs_approval', command: 'npm install' });
    expect(runner.calls).toBe(0);
  });

  it('runs a risky command once the person has approved its exact text', async () => {
    const runner = runnerReturning('passed', 'Tests  1 passed');
    const outcome = await runCommandCheck({ ...base, command: 'npm install', approved: ['npm install'] }, fake(runner));
    expect(outcome.status).toBe('passed');
    expect(runner.calls).toBe(1);
  });

  it('reports a timeout and a stop as their own outcomes', async () => {
    const timed = await runCommandCheck({ ...base, command: 'npm test' }, fake(runnerReturning('failed', '', { timedOut: true })));
    expect(timed).toMatchObject({ status: 'timed_out', command: 'npm test' });
    const controller = new AbortController();
    controller.abort();
    const stopped = await runCommandCheck({ ...base, command: 'npm test', signal: controller.signal }, fake(runnerReturning('passed', 'Tests 1 passed')));
    expect(stopped).toMatchObject({ status: 'stopped' });
  });

  it('fails a command that is not a plain program', async () => {
    const outcome = await runCommandCheck({ ...base, command: 'npm test && rm x' }, fake(runnerReturning('passed', '')));
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(outcome.status === 'failed' && outcome.reason).toContain('several check: command: lines');
  });
});
