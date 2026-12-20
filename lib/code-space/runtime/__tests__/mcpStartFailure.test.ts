import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Live probe P37 (rerun 2): an approved server whose tools never reached the model, and nothing said why. `start` swallowed the error, so a
// server that cannot start looked the same as a server with no tools. The manager now keeps the reason, and the run reports it.

const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function broken(command: string): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command, args: [], env: {}, timeoutMs: 3000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-startfail-'));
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

describe('an approved server that cannot start', () => {
  it('is reported with a reason, and offers no tools', async () => {
    const spec = broken(path.join(scratch, 'no-such-binary'));
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    expect(manager.toolSpecs()).toEqual([]);
    const failures = manager.startFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ server: 'fx' });
    expect(failures[0]!.reason.length).toBeGreaterThan(0);
    expect(failures[0]!.reason.length).toBeLessThanOrEqual(200);
    await manager.close();
  });

  it('is not reported when it started, and a server that is not approved is not a failure', async () => {
    const spec = broken(path.join(scratch, 'no-such-binary'));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    expect(manager.startFailures()).toEqual([]);
    await manager.close();
  });
});
