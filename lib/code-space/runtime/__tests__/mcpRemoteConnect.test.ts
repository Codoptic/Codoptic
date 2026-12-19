import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TokenStore } from '../mcp/oauth';
import { startRemoteConnect } from '../mcp/remoteConnect';
import { loadMcpServers } from '../mcp/configFile';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Remote OAuth connect route (MCP audit F12, F14, F24): only an approved remote server starts an authorisation, and the
// response carries the address to open. Nothing starts for an unknown, local or unapproved server.

let scratch: string;
let root: string;
let userFile: string;
let store: TokenStore;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-connect-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  userFile = path.join(scratch, 'home', 'mcp.json');
  await mkdir(path.dirname(userFile), { recursive: true });
  store = new TokenStore(path.join(scratch, 'home', 'mcp-tokens.json'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await writeFile(
    userFile,
    JSON.stringify({
      mcpServers: {
        local: { command: 'node', args: ['server.js'] },
        docs: { url: 'https://docs.example.test/mcp' },
      },
    }),
  );
});

afterEach(async () => {
  delete process.env.CODOPTIC_TRUST_FILE;
  await rm(scratch, { recursive: true, force: true });
});

describe('startRemoteConnect (MCP F12, F14, F24)', () => {
  it('refuses a server that is not in the configuration', async () => {
    const result = await startRemoteConnect({ root, serverName: 'missing', userFile, store });
    expect(result).toMatchObject({ ok: false, reason: 'unknown_server' });
  });

  it('refuses a local server, which has no browser authorisation', async () => {
    const result = await startRemoteConnect({ root, serverName: 'local', userFile, store });
    expect(result).toMatchObject({ ok: false, reason: 'not_remote' });
  });

  it('refuses a remote server the user has not approved', async () => {
    await grantWorkspaceTrust(root, instructionHash([]));
    const result = await startRemoteConnect({ root, serverName: 'docs', userFile, store });
    expect(result).toMatchObject({ ok: false, reason: 'not_approved' });
  });

  it('refuses when the configuration changed after approval', async () => {
    const { servers } = await loadMcpServers(root, userFile);
    const approved = servers.find((server) => server.name === 'docs')!;
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(approved));
    await writeFile(userFile, JSON.stringify({ mcpServers: { docs: { url: 'https://other.example.test/mcp' } } }));
    const result = await startRemoteConnect({ root, serverName: 'docs', userFile, store });
    expect(result).toMatchObject({ ok: false, reason: 'not_approved' });
  });

  it('closes the loopback listener when discovery fails, so no port stays open', async () => {
    const { servers } = await loadMcpServers(root, userFile);
    const approved = servers.find((server) => server.name === 'docs')!;
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(approved));
    const serversBefore = process.getActiveResourcesInfo().filter((kind) => kind === 'TCPServerWrap').length;
    await startRemoteConnect({
      root,
      serverName: 'docs',
      userFile,
      store,
      fetchFn: async () => {
        throw new Error('network unreachable');
      },
    });
    // server.close() releases its handle on a later turn of the event loop, so let it run before counting.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const serversAfter = process.getActiveResourcesInfo().filter((kind) => kind === 'TCPServerWrap').length;
    expect(serversAfter).toBe(serversBefore);
  });

  it('reports a failed authorisation as a structured result, not a thrown error', async () => {
    const { servers } = await loadMcpServers(root, userFile);
    const approved = servers.find((server) => server.name === 'docs')!;
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(approved));
    const result = await startRemoteConnect({
      root,
      serverName: 'docs',
      userFile,
      store,
      fetchFn: async () => {
        throw new Error('network unreachable');
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('failed');
  });
});
