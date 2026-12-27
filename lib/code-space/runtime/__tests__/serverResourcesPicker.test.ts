import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { mcpServerFingerprint } from '../mcpApproval';
import { rememberOffers } from '../mcp/serverOffers';
import { serverResourcesForProject } from '../mcp/serverPrompts';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// The `@` picker lists the resources of approved servers only. Listing never starts a server, and an unapproved one is not listed.
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
const originalState = process.env.CODOPTIC_STATE_DIR;
let scratch: string;
let root: string;

function server(): StdioServerSpec {
  return { name: 'notion', scope: 'project', transport: 'stdio', command: process.execPath, args: ['/nonexistent/server.mjs'], env: {}, timeoutMs: 5000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-picker-res-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  process.env.CODOPTIC_STATE_DIR = path.join(scratch, 'state');
  await rememberOffers(server(), { prompts: [], resources: [{ uri: 'notion://page/abc', name: 'Roadmap', description: '', mimeType: 'text/plain' }] });
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  if (originalState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = originalState;
  await rm(scratch, { recursive: true, force: true });
});

describe('serverResourcesForProject', () => {
  it('lists the resources of an approved server in a trusted folder', async () => {
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'notion', mcpServerFingerprint(server()));
    const listed = await serverResourcesForProject(root, { servers: [server()] });
    expect(listed).toEqual([{ server: 'notion', uri: 'notion://page/abc', name: 'Roadmap' }]);
  });

  it('lists nothing for a server nobody approved', async () => {
    await grantWorkspaceTrust(root, instructionHash([]));
    expect(await serverResourcesForProject(root, { servers: [server()] })).toEqual([]);
  });

  it('lists nothing in a folder that is not trusted', async () => {
    // A folder with instructions that nobody trusted yet: none of its servers is started, so none is listed.
    await writeFile(path.join(root, 'AGENTS.md'), '# Rules\nBe brief.\n');
    await grantMcpServerApproval(root, 'notion', mcpServerFingerprint(server()));
    expect(await serverResourcesForProject(root, { servers: [server()] })).toEqual([]);
  });
});
