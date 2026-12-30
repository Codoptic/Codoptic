import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStatus, settleSetup, startSetup, type Runner } from '../setupJob';
import type { PlanStep } from '../setupPlan';

const steps: PlanStep[] = [
  { id: 'venv', label: 'Make a Python environment', argv: ['python3.12', '-m', 'venv', '/tmp/v'] },
  { id: 'install', label: 'Install mlx-whisper', argv: ['/tmp/v/bin/python', '-m', 'pip', 'install', 'mlx-whisper'] },
  { id: 'check', label: 'Check that the speech runtime starts', argv: ['/tmp/v/bin/python', 'worker.py', '--check'] },
];

/** A fake installer: each command succeeds unless its program is listed with an exit code. */
function fakeRunner(exit: Record<string, number> = {}, calls: string[][] = []): Runner {
  return async (argv, onLine) => {
    calls.push(argv);
    onLine(`ran ${argv[argv.length - 1]}`);
    return exit[argv.join(' ')] ?? 0;
  };
}

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(async () => {
  await settleSetup();
});

describe('Set up run', () => {
  it('runs each step in order and reports done, then tells the caller once', async () => {
    const calls: string[][] = [];
    const onDone = vi.fn();
    expect(startSetup(steps, { run: fakeRunner({}, calls), onDone })).toBe(true);
    await settleSetup();
    expect(calls.map((argv) => argv[0])).toEqual(['python3.12', '/tmp/v/bin/python', '/tmp/v/bin/python']);
    expect(setupStatus().status).toBe('done');
    expect(setupStatus().steps.every((step) => step.status === 'done')).toBe(true);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('stops at the step that failed, with a readable message and the last line', async () => {
    const onDone = vi.fn();
    startSetup(steps, { run: fakeRunner({ '/tmp/v/bin/python -m pip install mlx-whisper': 1 }), onDone });
    await settleSetup();
    const status = setupStatus();
    expect(status.status).toBe('failed');
    expect(status.steps.map((step) => step.status)).toEqual(['done', 'failed', 'waiting']);
    expect(status.error).toMatch(/speech package could not be installed/);
    expect(status.error).toMatch(/Last line: ran mlx-whisper/);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a retry resumes at the failed step and does not repeat the steps that worked', async () => {
    startSetup(steps, { run: fakeRunner({ '/tmp/v/bin/python -m pip install mlx-whisper': 1 }) });
    await settleSetup();
    const calls: string[][] = [];
    expect(startSetup(steps, { run: fakeRunner({}, calls), resume: true })).toBe(true);
    await settleSetup();
    expect(calls.map((argv) => argv.join(' '))).toEqual(['/tmp/v/bin/python -m pip install mlx-whisper', '/tmp/v/bin/python worker.py --check']);
    expect(setupStatus().status).toBe('done');
  });

  it('does not start a second run while one is going', async () => {
    let open = false;
    const releases: Array<() => void> = [];
    // Each command waits until the test lets it finish; later commands then run straight through.
    const gated: Runner = () =>
      open ? Promise.resolve(0) : new Promise((resolve) => releases.push(() => resolve(0)));
    expect(startSetup(steps, { run: gated })).toBe(true);
    expect(startSetup(steps, { run: fakeRunner() })).toBe(false);
    open = true;
    releases.splice(0).forEach((release) => release());
    await settleSetup();
    expect(setupStatus().status).toBe('done');
  });

  it('reports a failure to start the program as a failed step, not a crash', async () => {
    const broken: Runner = async () => {
      throw new Error('spawn failed');
    };
    startSetup(steps, { run: broken });
    await settleSetup();
    expect(setupStatus().status).toBe('failed');
    expect(setupStatus().error).toMatch(/Make a Python environment|environment could not be made/);
  });
});
