// Round six review, point 2. The file may give a tool call up to the call ceiling (10 minutes). Starting and listing still stop after 120 s.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readMcpConfigFile } from '../mcp/configFile';
import { MAX_CALL_MS, QUICK_STEP_MAX_MS, quickLimitMs } from '../mcp/session';

describe('the timeout a file may set', () => {
  it('accepts a timeout above two minutes, up to the call ceiling, and refuses more', async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-limits-'));
    try {
      await mkdir(scratch, { recursive: true });
      const file = path.join(scratch, 'mcp.json');
      await writeFile(file, JSON.stringify({ mcpServers: { long: { command: 'node', timeoutMs: 300000 }, ceiling: { command: 'node', timeoutMs: MAX_CALL_MS } } }));
      const read = await readMcpConfigFile(file, 'user');
      expect(read.ok).toBe(true);
      const byName = Object.fromEntries((read.ok ? read.servers : []).map((server) => [server.name, server]));
      expect(byName.long).toMatchObject({ timeoutMs: 300_000, timeoutDefaulted: false });
      expect(byName.ceiling).toMatchObject({ timeoutMs: MAX_CALL_MS });

      await writeFile(file, JSON.stringify({ mcpServers: { over: { command: 'node', timeoutMs: MAX_CALL_MS + 1 } } }));
      expect((await readMcpConfigFile(file, 'user')).ok).toBe(false);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('starting, listing and reading stop after at most 120 seconds, whatever the file says', () => {
    expect(QUICK_STEP_MAX_MS).toBe(120_000);
    expect(quickLimitMs(300_000)).toBe(120_000);
    expect(quickLimitMs(30_000)).toBe(30_000);
  });
});
