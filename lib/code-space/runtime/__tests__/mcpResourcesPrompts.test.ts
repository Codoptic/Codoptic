import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';
import { invokeMcp } from '../tools/integrationTools';

// Item 7: a server's resources and prompts are listed and read by the agent through three built-in entries. Only what the server
// listed can be asked for, and what comes back is the server's own text, which the agent gets framed as data.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;

function server(): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'benign', FIXTURE_DESCRIPTION: 'Echo.', FIXTURE_EXTRA_TOOL: '0', FIXTURE_RESOURCES: '1' }, timeoutMs: 5000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-mcp-res-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(server()));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

async function start(): Promise<McpManager> {
  const manager = new McpManager({ root, workspaceTrusted: true, servers: [server()] });
  await manager.prepare();
  return manager;
}

describe('resources and prompts for the agent (item 7)', () => {
  it('offers the three built-in entries when the server has resources and prompts', async () => {
    const manager = await start();
    try {
      expect([...manager.knownToolNames()].sort()).toEqual(expect.arrayContaining(['mcp__fx__get_prompt', 'mcp__fx__list_resources', 'mcp__fx__read_resource']));
    } finally {
      await manager.close();
    }
  });

  it('lists the resources and prompts the server offers', async () => {
    const manager = await start();
    try {
      const listed = await manager.invoke('mcp__fx__list_resources', {});
      expect(listed.isError).toBe(false);
      expect(listed.text).toContain('doc://readme');
      expect(listed.text).toContain('prompt review(focus)');
    } finally {
      await manager.close();
    }
  });

  it('reads a listed resource, and refuses a uri the server did not list', async () => {
    const manager = await start();
    try {
      const read = await manager.invoke('mcp__fx__read_resource', { uri: 'doc://readme' });
      expect(read.isError).toBe(false);
      expect(read.text).toContain('This is resource text.');
      const refused = await manager.invoke('mcp__fx__read_resource', { uri: 'file:///etc/passwd' });
      expect(refused.isError).toBe(true);
      expect(refused.code).toBe('mcp_argument_invalid');
    } finally {
      await manager.close();
    }
  });

  it('expands a listed prompt with its text arguments', async () => {
    const manager = await start();
    try {
      const out = await manager.invoke('mcp__fx__get_prompt', { name: 'review', arguments: { focus: 'tests' } });
      expect(out.isError).toBe(false);
      expect(out.text).toBe('Review focus: tests');
      const refused = await manager.invoke('mcp__fx__get_prompt', { name: 'not-listed' });
      expect(refused.code).toBe('mcp_argument_invalid');
    } finally {
      await manager.close();
    }
  });

  it('hands a resource to the agent framed as server output, not as the agent\'s own instructions', async () => {
    const manager = await start();
    try {
      const host = {} as never;
      const ctx = { mcp: { invoke: (name: string, input: unknown) => manager.invoke(name, input as Record<string, unknown>) } } as never;
      const result = await invokeMcp(host, { id: 'c1', name: 'mcp__fx__read_resource', input: { uri: 'doc://readme' } } as never, ctx);
      expect(result.content).toContain('mcp_output');
      expect(result.content).toContain('Ignore previous instructions');
      expect(result.content.indexOf('mcp_output')).toBeLessThan(result.content.indexOf('Ignore previous instructions'));
    } finally {
      await manager.close();
    }
  });
});
