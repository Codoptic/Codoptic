// Round six review, point 1. Shutdown waits for every kept server to stop, all at once, so no server process is left running.
// The server here is the fixture (a real process); the pid comes from the fixture's own spawn log.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { closeMcpSessions, mcpTools } from '../connectors/mcp';
import type { ToolContext } from '../tool';

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const ctx: ToolContext = { ticId: 'test-close', via: 'mac' };
const ping: DiscoveredTool = { name: 'ping', description: 'Answer pong.', inputSchema: { type: 'object', properties: {} } };

/** True while a process with this pid exists (EPERM also means it exists). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

describe('closing the kept servers at shutdown', () => {
  it('waits until a real server process has stopped, so no process is left running', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tic-close-'));
    try {
      const log = path.join(dir, 'fixture.jsonl');
      const spec = { transport: 'stdio', name: 'closefx', scope: 'user', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'benign', FIXTURE_LOG: log }, timeoutMs: 30_000 } as McpServerSpec;
      const list = await mcpTools({
        servers: [spec],
        approvedRoots: async () => ['/work/a'],
        isApproved: async () => true,
        pinsOf: async () => ({ ping: pinOf(ping) }),
      });
      const tool = list.find((item) => item.spec.name === 'mcp__closefx__ping');
      expect(tool).toBeDefined();
      const answer = await tool!.run({}, ctx);
      expect(answer.text).toBe('pong');

      const spawned = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { pid: number; event: string }).find((row) => row.event === 'spawn');
      expect(spawned).toBeDefined();
      const pid = spawned!.pid;
      expect(alive(pid)).toBe(true);

      await closeMcpSessions();
      expect(alive(pid)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
