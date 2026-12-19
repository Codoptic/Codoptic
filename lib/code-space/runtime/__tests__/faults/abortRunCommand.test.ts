import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TerminalRunner } from '../../terminalRunner';

// Fault F8 (benchmark spec 2): the run is stopped while a command runs. The command must end promptly, and no child it
// started may keep running. The child writes its pid to a file so the test can check it is gone.

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fault-f8-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('fault F8: abort while a command runs', () => {
  it('ends the command promptly and leaves no child running', async () => {
    const pidFile = path.join(dir, 'child.pid');
    const controller = new AbortController();
    const runner = new TerminalRunner();
    const started = Date.now();
    const run = runner.run(
      {
        kind: 'shell',
        command: '/bin/sh',
        args: ['-c', `sleep 30 & echo $! > ${pidFile}; wait`],
        cwd: dir,
        reason: 'fault F8',
        timeoutMs: 60_000,
        display: 'sleep 30',
      },
      dir,
      controller.signal,
      { allowRisky: true },
    );
    // Wait until the child has written its pid, then abort the run.
    for (let i = 0; i < 100; i += 1) {
      const fs = await import('node:fs/promises');
      const text = await fs.readFile(pidFile, 'utf8').catch(() => '');
      if (text.trim()) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    controller.abort();
    const result = await run;
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(10_000);
    expect(result.status).toBe('skipped');
    const fs = await import('node:fs/promises');
    const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    expect(pid).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(alive(pid)).toBe(false);
  }, 30_000);
});
