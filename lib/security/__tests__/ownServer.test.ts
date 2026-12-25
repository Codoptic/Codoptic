import { spawnSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from '@/lib/code-space/runtime/browserController';
import { buildSeatbeltProfile, seatbeltWorks } from '@/lib/code-space/runtime/sandboxRuntime';
import { requiresApprovalAuthority } from '../approvalAuthority';
import { isOwnServerUrl, ownServerBrowserArgs } from '../ownServer';

const saved = process.env.PORT;
afterEach(() => {
  if (saved === undefined) delete process.env.PORT;
  else process.env.PORT = saved;
});

describe("the agent cannot reach Codoptic's own server", () => {
  it.each(['http://localhost:3203/', 'http://127.0.0.1:3203/code', 'http://127.0.0.2:3203', 'http://[::1]:3203', 'http://[::ffff:127.0.0.1]:3203', 'http://2130706433:3203', 'http://a.localhost:3203', 'http://localhost.:3203', 'ws://0.0.0.0:3203'])('%s is this server', (url) => {
    expect(isOwnServerUrl(url, { PORT: '3203' })).toBe(true);
  });

  it.each(['http://localhost:3000/', 'https://example.com:3203/', 'http://127.0.0.1/', 'not a url'])('%s is not', (url) => {
    expect(isOwnServerUrl(url, { PORT: '3203' })).toBe(false);
  });

  it('blocks nothing when the port is not known', () => {
    expect(isOwnServerUrl('http://localhost:3000', {})).toBe(false);
    expect(ownServerBrowserArgs({})).toEqual([]);
  });

  it('gives the browser a block below the page, and uses installed Chrome when Playwright has none', async () => {
    process.env.PORT = '3203';
    const launch = vi.fn().mockRejectedValueOnce(new Error("Executable doesn't exist at /x")).mockResolvedValueOnce({ ok: true });
    expect(await launchBrowser({ launch })).toEqual({ ok: true });
    expect(launch.mock.calls[0]![0].args[0]).toContain('MAP localhost:3203 ~NOTFOUND');
    expect(launch.mock.calls[1]![0]).toMatchObject({ channel: 'chrome', args: launch.mock.calls[0]![0].args });
  });

  it('says what to install when there is no browser at all', async () => {
    const launch = vi.fn().mockRejectedValue(new Error("Executable doesn't exist at /x"));
    await expect(launchBrowser({ launch })).rejects.toThrow(/Install Google Chrome/);
  });

  // The real sandbox, both for an ordinary command and for one a person let out of it.
  it.skipIf(!seatbeltWorks()).each([false, true])('refuses a sandboxed command, and only on that port (escalated: %s)', async (minimal) => {
    const servers = await Promise.all([0, 1].map(() => new Promise<http.Server>((resolve) => {
      const server = http.createServer((_req, res) => res.end('ok'));
      server.listen(0, '127.0.0.1', () => resolve(server));
    })));
    const [own, other] = servers.map((server) => (server.address() as AddressInfo).port);
    process.env.PORT = String(own);
    const profile = buildSeatbeltProfile({ root: os.tmpdir(), network: true, minimal });
    // Connects only: the server lives in this process, which is blocked while spawnSync waits.
    const connect = (port: number) =>
      spawnSync('sandbox-exec', ['-p', profile, process.execPath, '-e', `require('net').connect(${port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(7))`], { timeout: 10_000 }).status;
    try {
      expect(connect(own!)).toBe(7);
      expect(connect(other!)).toBe(0);
    } finally {
      servers.forEach((server) => server.close());
    }
  });

  it('asks for the page, not only the token, to save or start a schedule', () => {
    for (const route of ['schedules', 'schedules/s1', 'schedules/s1/run']) expect(requiresApprovalAuthority(`/api/code-space/${route}`)).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/runs/active')).toBe(false);
  });
});
