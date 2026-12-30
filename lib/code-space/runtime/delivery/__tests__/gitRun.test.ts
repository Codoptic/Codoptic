import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runGit } from '../gitRun';

// A "git" on PATH that never finishes. The process must not be frozen by it: a timer in this process keeps firing meanwhile,
// and the call ends with a plain reason after its timeout.
let bin: string;
let oldPath: string | undefined;
beforeEach(async () => {
  bin = await mkdtemp(path.join(os.tmpdir(), 'deliv-hang-'));
  await writeFile(path.join(bin, 'git'), '#!/bin/sh\nsleep 30\n');
  await chmod(path.join(bin, 'git'), 0o755);
  oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
});
afterEach(async () => {
  process.env.PATH = oldPath;
  await rm(bin, { recursive: true, force: true });
});

describe('a hanging git does not freeze the server', () => {
  it('another timer fires during the call, and the call ends with a plain reason', async () => {
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 20);
    const started = Date.now();
    const result = await runGit(bin, ['status'], { timeoutMs: 400 });
    clearInterval(timer);
    const took = Date.now() - started;
    expect(result.timedOut).toBe(true);
    expect(result.error).toBe('git status did not finish in 0.4 seconds, so it was stopped.');
    expect(took).toBeLessThan(5_000);
    expect(ticks).toBeGreaterThan(5);
  });

  it('a git that does not ask for a password is run with the prompt switched off', async () => {
    await writeFile(path.join(bin, 'git'), '#!/bin/sh\necho "$GIT_TERMINAL_PROMPT"\n');
    const result = await runGit(bin, ['status'], { timeoutMs: 5_000 });
    expect(result.stdout.trim()).toBe('0');
  });
});
