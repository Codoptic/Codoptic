import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readMcpConfigFile } from '../mcp/configFile';
import { CALL_WITHOUT_PROGRESS_MS, McpSession, callWindowOf } from '../mcp/session';
import type { StdioServerSpec } from '../mcp/configFile';

// Round six review, point 1. Most servers send no progress, so a plain call got 30 seconds and its server was killed at that point.
// A call now gets five minutes without progress, unless the person's file gives a timeout for that server, which is then obeyed.
// The scaled tests keep the same logic short; the real 40-second run is gated by W6_REAL_40S so the suite does not wait for it.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');

function stdio(env: Record<string, string>, timeoutMs: number, timeoutDefaulted: boolean): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'slow-answer', ...env }, timeoutMs, timeoutDefaulted };
}

describe('the window a tool call gets', () => {
  it('is five minutes for a server whose file gives no timeout, and the file\'s own time otherwise', () => {
    expect(callWindowOf({ timeoutMs: 30_000, timeoutDefaulted: true })).toBe(CALL_WITHOUT_PROGRESS_MS);
    expect(CALL_WITHOUT_PROGRESS_MS).toBe(300_000);
    expect(callWindowOf({ timeoutMs: 45_000, timeoutDefaulted: false })).toBe(45_000);
    expect(callWindowOf({ timeoutMs: 45_000 })).toBe(45_000);
  });

  it('the file\'s timeout is read as given, and a file without one is marked as defaulted', async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-window-'));
    try {
      await mkdir(scratch, { recursive: true });
      const file = path.join(scratch, 'mcp.json');
      await writeFile(file, JSON.stringify({ mcpServers: { plain: { command: 'node' }, timed: { command: 'node', timeoutMs: 45000 } } }));
      const read = await readMcpConfigFile(file, 'user');
      expect(read.ok).toBe(true);
      const byName = Object.fromEntries((read.ok ? read.servers : []).map((server) => [server.name, server]));
      expect(byName.plain).toMatchObject({ timeoutMs: 30_000, timeoutDefaulted: true });
      expect(byName.timed).toMatchObject({ timeoutMs: 45_000, timeoutDefaulted: false });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('scaled: a server that answers after a window with no progress succeeds when its file gives no timeout', async () => {
    // The real case is a 40-second answer inside the five-minute window; here 3 seconds inside a 5-second window.
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '3000' }, 1000, true), { silentCallMs: 5000 });
    await session.start();
    const outcome = await session.callTool('echo', { text: 'x' });
    expect(outcome.text).toBe('answered after 3000 ms');
    await session.close();
  });

  it('scaled: a server whose file gives a timeout is still stopped at that timeout', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '3000' }, 1000, false), { silentCallMs: 5000 });
    await session.start();
    await expect(session.callTool('echo', { text: 'x' })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    await session.close();
  });

  it.skipIf(!process.env.W6_REAL_40S)('real: a server that answers after 40 seconds with no progress succeeds in the default window', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '40000' }, 30_000, true));
    await session.start();
    const outcome = await session.callTool('echo', { text: 'x' });
    expect(outcome.text).toBe('answered after 40000 ms');
    await session.close();
  }, 90_000);
});
