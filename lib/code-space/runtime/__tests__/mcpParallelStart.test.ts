import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Round six W6.3 (audit A3 F10, disproof D3 F10). Approved servers used to start one after another, so ten servers of two seconds
// each took about twenty seconds before the first model turn. They now start side by side, five at a time: ten are up in two waves.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function server(index: number): StdioServerSpec {
  return { name: `fx${index}`, scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'benign', FIXTURE_START_MS: '2000' }, timeoutMs: 30_000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-parallel-'));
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

describe('starting several approved servers', () => {
  it('ten servers of two seconds each are all up in under seven seconds', async () => {
    const servers = Array.from({ length: 10 }, (_, index) => server(index));
    for (const spec of servers) await grantMcpServerApproval(root, spec.name, mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers });
    const started = Date.now();
    await manager.prepare();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(7000);
    for (const spec of servers) expect(manager.toolCount(spec.name)).toBeGreaterThan(0);
    await manager.close();
  });
});
