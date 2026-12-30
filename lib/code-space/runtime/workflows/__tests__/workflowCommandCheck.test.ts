// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { commandOf, runCommandCheck, type CommandRun } from '../workflowCommandCheck';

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

  it('refuses a command that chains, pipes or redirects', () => {
    expect(commandOf('npm test && npm run lint')).toBeNull();
    expect(commandOf('npm test | tee out.txt')).toBeNull();
    expect(commandOf('npm test > out.txt')).toBeNull();
    expect(commandOf('   ')).toBeNull();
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
    expect(outcome).toMatchObject({ status: 'failed', reason: 'not a plain command' });
  });
});
