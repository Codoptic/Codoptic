import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Round six W6.1, disproof D3 "worse" 1. A call past its limit used to count as a crash, so each timeout moved the server toward the
// restart pause. A silent timeout now restarts the server for the next call without a crash being counted; a timeout after progress
// keeps the server running, so nothing is restarted at all.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function server(env: Record<string, string>): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'slow-answer', ...env }, timeoutMs: 1000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-timeout-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

describe('a timed-out call in a run', () => {
  it('a silent timeout is not a crash: the next call restarts the server and nothing is counted or paused', async () => {
    const spec = server({ FIXTURE_DELAY_MS: '3000' });
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    const failures: string[] = [];
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], onFailure: (name, reason) => failures.push(`${name}: ${reason}`) });
    await manager.prepare();
    const slow = await manager.invoke('mcp__fx__echo', { text: 'x' });
    expect(slow).toMatchObject({ isError: true, code: 'mcp_call_timeout' });
    const next = await manager.invoke('mcp__fx__ping', {});
    expect(next).toMatchObject({ isError: false, text: 'pong' });
    expect(failures).toEqual([]);
    expect(manager.startFailures()).toEqual([]);
    await manager.close();
  });

  it('a timeout after progress keeps the server, and the next call runs on it', async () => {
    const spec = server({ FIXTURE_DELAY_MS: '30000', FIXTURE_PROGRESS_MS: '200', FIXTURE_PROGRESS_COUNT: '2' });
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    const failures: string[] = [];
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], onFailure: (name, reason) => failures.push(`${name}: ${reason}`) });
    await manager.prepare();
    const slow = await manager.invoke('mcp__fx__echo', { text: 'x' }, { onProgress: () => undefined });
    expect(slow).toMatchObject({ isError: true, code: 'mcp_call_timeout' });
    expect(await manager.invoke('mcp__fx__ping', {})).toMatchObject({ isError: false, text: 'pong' });
    expect(failures).toEqual([]);
    await manager.close();
  });
});
