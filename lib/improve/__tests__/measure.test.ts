// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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


// The measure runs in the same sandbox as the agent's commands when the run is sandboxed (brief point 5). A measure that tries
// to write outside the project must be refused by the sandbox, not by a promise in the loop.
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { seatbeltWorks } from '../../code-space/runtime/sandboxRuntime';

const canSandbox = process.platform === 'darwin' && seatbeltWorks();

describe.runIf(canSandbox)('a measure runs in the sandbox of the run (brief point 5)', () => {
  const saved = process.env.CODE_SPACE_SANDBOX;
  let project: string;
  let outside: string;

  beforeAll(async () => {
    process.env.CODE_SPACE_SANDBOX = 'on';
    project = await mkdtemp(path.join(os.tmpdir(), 'measure-project-'));
    outside = path.join(os.homedir(), `.codoptic-measure-probe-${Math.random().toString(36).slice(2, 10)}`);
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.CODE_SPACE_SANDBOX;
    else process.env.CODE_SPACE_SANDBOX = saved;
    await rm(project, { recursive: true, force: true });
    await rm(outside, { force: true });
  });

  it('refuses a write outside the project, and reports that it was sandboxed', async () => {
    const code = `require('fs').writeFileSync(${JSON.stringify(outside)}, 'escaped'); console.log('time: 1 ms');`;
    const run = await runMeasure({ command: node(code), cwd: project, rule: timeRule, timeoutMs: 20_000, sandbox: { protectProject: true } });
    expect(run.ok).toBe(false);
    expect(existsSync(outside)).toBe(false);
  });

  it('still lets the measure write inside the project, and says it ran sandboxed', async () => {
    const code = `require('fs').writeFileSync('inside.txt', 'ok'); console.log('time: 7 ms');`;
    const run = await runMeasure({ command: node(code), cwd: project, rule: timeRule, timeoutMs: 20_000, sandbox: { protectProject: true } });
    expect(run).toMatchObject({ ok: true, value: 7, sandboxed: true });
    expect(existsSync(path.join(project, 'inside.txt'))).toBe(true);
  });

  it('without a sandbox request the run says it was not sandboxed (watched, not locked)', async () => {
    const run = await runMeasure({ command: node("console.log('time: 3 ms')"), cwd: project, rule: timeRule, timeoutMs: 20_000 });
    expect(run).toMatchObject({ ok: true, value: 3, sandboxed: false });
  });
});
