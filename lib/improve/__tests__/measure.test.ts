// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { OUTPUT_CAP_BYTES, readNumber, runMeasure } from '../measure';

const node = (code: string) => `"${process.execPath}" -e ${JSON.stringify(code)}`;
const timeRule = { kind: 'line' as const, pattern: 'time: (\\d+) ms' };
const cwd = os.tmpdir();
const bystanders: ChildProcess[] = [];

afterAll(() => {
  // Only the processes this file started itself.
  for (const child of bystanders) if (child.pid !== undefined) child.kill('SIGKILL');
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('readNumber', () => {
  it('reads the one number the pattern matches', () => {
    expect(readNumber('warming up\ntime: 150 ms\n', timeRule)).toEqual({ ok: true, value: 150 });
  });

  it('refuses when nothing matches, rather than reading zero', () => {
    const r = readNumber('done', timeRule);
    expect(r.ok).toBe(false);
  });

  it('refuses when the pattern matches more than once', () => {
    const r = readNumber('time: 1 ms\ntime: 2 ms', timeRule);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/matched 2 times/);
  });

  it('reads a JSON field by its path', () => {
    expect(readNumber('{"bench":{"ms":212.5}}', { kind: 'json', path: ['bench', 'ms'] })).toEqual({ ok: true, value: 212.5 });
  });

  it('refuses output larger than the cap', () => {
    const r = readNumber('x'.repeat(OUTPUT_CAP_BYTES + 1), timeRule);
    expect(r.ok).toBe(false);
  });
});

describe('runMeasure', () => {
  it('runs the command in its folder and returns the number it printed', async () => {
    const run = await runMeasure({ command: node("console.log('time: 150 ms')"), cwd, rule: timeRule, timeoutMs: 20_000 });
    expect(run).toMatchObject({ ok: true, value: 150, exitCode: 0 });
  });

  it('a non-zero exit is an error, never a zero', async () => {
    const run = await runMeasure({ command: node("console.log('time: 0 ms'); process.exit(3)"), cwd, rule: timeRule, timeoutMs: 20_000 });
    expect(run.ok).toBe(false);
    expect(run.value).toBeUndefined();
    expect(run.error).toMatch(/exited with code 3/);
  });

  it('a command that prints no number is an error, never a keep', async () => {
    const run = await runMeasure({ command: node("console.log('ok')"), cwd, rule: timeRule, timeoutMs: 20_000 });
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/No number/);
  });

  it('output past 1 MB stops the measure and is an error', async () => {
    const run = await runMeasure({ command: node("process.stdout.write('x'.repeat(2*1024*1024))"), cwd, rule: timeRule, timeoutMs: 20_000 });
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/larger than 1 MB/);
  });

  it('a measure past its time limit is stopped and is an error', async () => {
    let pid: number | undefined;
    const run = await runMeasure({
      command: node('setTimeout(() => {}, 60000)'),
      cwd,
      rule: timeRule,
      timeoutMs: 300,
      onStart: (p) => (pid = p),
    });
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/longer than/);
    expect(pid).toBeDefined();
    expect(alive(pid!)).toBe(false);
  });

  it('Stop ends only the measure it started; another process of the same kind keeps running', async () => {
    // A bystander this test starts itself, with the same program as the measure. Stop must not touch it.
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    bystanders.push(bystander);
    await new Promise<void>((resolve) => bystander.once('spawn', () => resolve()));
    const controller = new AbortController();
    let pid: number | undefined;
    const running = runMeasure({
      command: node('setInterval(() => {}, 1000)'),
      cwd,
      rule: timeRule,
      timeoutMs: 60_000,
      signal: controller.signal,
      onStart: (p) => (pid = p),
    });
    await vi.waitFor(() => expect(pid).toBeDefined(), { timeout: 20_000, interval: 20 });
    controller.abort();
    const run = await running;
    expect(run).toMatchObject({ ok: false, stopped: true });
    expect(alive(pid!)).toBe(false);
    expect(alive(bystander.pid!)).toBe(true);
  });
});

