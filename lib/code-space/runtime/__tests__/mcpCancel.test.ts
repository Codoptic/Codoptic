import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { McpSession } from '../mcp/session';
import type { StdioServerSpec } from '../mcp/configFile';

// M3: a stop of the run reaches the call. The fixture's `slow-call` mode never answers, so the stop is the only way out.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');

function stdio(name: string, mode: string): StdioServerSpec {
  return { name, scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: mode }, timeoutMs: 30_000 };
}

describe('stopping a tool call', () => {
  it('a stop ends the call at once with a cancelled code, not the server timeout', async () => {
    const session = new McpSession(stdio('fx', 'slow-call'));
    await session.start();
    const controller = new AbortController();
    const started = Date.now();
    const pending = session.callTool('echo', { text: 'x' }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(pending).rejects.toMatchObject({ code: 'mcp_call_cancelled' });
    expect(Date.now() - started).toBeLessThan(10_000);
    await session.close();
  });
});
