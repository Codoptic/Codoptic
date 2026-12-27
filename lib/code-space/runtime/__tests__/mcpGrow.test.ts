import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager, type HeldMcpTool } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Audit F2 (decision 2): a tool a server adds while a run works is raised to the person during the run, and offered at once
// when it is accepted. Before, it was refused for the whole run and no card was ever raised.
const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function grower(): StdioServerSpec {
  return { name: 'grower', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'grow' }, timeoutMs: 5000 };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-grow-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, 'grower', mcpServerFingerprint(grower()));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

describe('a tool added during a run (audit F2)', () => {
  it('is raised to the person during the run, and held back until it is answered', async () => {
    const raised: HeldMcpTool[][] = [];
    const manager = new McpManager({
      root,
      workspaceTrusted: true,
      servers: [grower()],
      onHeld: async (_server, held) => {
        raised.push(held);
        return false;
      },
    });
    await manager.prepare();
    await manager.invoke('mcp__grower__grow', {});
    await settle();
    expect(raised.flat().map((tool) => `${tool.tool}:${tool.kind}`)).toEqual(['extra:new']);
    expect(await manager.invoke('mcp__grower__extra', {})).toMatchObject({ isError: true, code: 'mcp_tool_changed' });
    await manager.close();
  });

  it('is offered at once when the person accepts it in the run (Full Access never asks)', async () => {
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [grower()], onHeld: async () => true });
    await manager.prepare();
    await manager.invoke('mcp__grower__grow', {});
    await settle();
    expect(manager.toolSpecs().map((spec) => spec.name)).toContain('mcp__grower__extra');
    expect(await manager.invoke('mcp__grower__extra', {})).toMatchObject({ isError: false });
    await manager.close();
  });
});
