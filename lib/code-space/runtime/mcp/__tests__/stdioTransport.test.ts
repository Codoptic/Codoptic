import { afterEach, describe, expect, it } from 'vitest';
import os from 'node:os';
import { StdioProcessTransport } from '../stdioTransport';

// A server that exits while a helper it started is still running in the server's process group. close() must still signal that
// group: before the fix it returned at once because the server had exited, and the helper lived on. Only a helper of this test's
// own server is started, and it is killed in afterEach if the test fails.
const helpers: number[] = [];
afterEach(() => {
  for (const pid of helpers.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('StdioProcessTransport.close', () => {
  it.skipIf(process.platform === 'win32')('kills a helper that outlives a server which has already exited', async () => {
    // The server starts a long sleep in its own group, prints its pid on stderr (not JSON, so it is only kept as the stderr tail) and exits.
    const transport = new StdioProcessTransport({
      command: '/bin/sh',
      args: ['-c', 'sleep 60 & echo "helper=$!" >&2; exit 0'],
      env: {},
      cwd: os.tmpdir(),
    });
    await transport.start();
    const deadline = Date.now() + 5000;
    while (!transport.isExited && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transport.isExited).toBe(true);
    const match = /helper=(\d+)/.exec(transport.stderr);
    expect(match).not.toBeNull();
    const helper = Number(match![1]);
    helpers.push(helper);
    expect(alive(helper)).toBe(true);

    await transport.close();

    expect(alive(helper)).toBe(false);
  });
});
