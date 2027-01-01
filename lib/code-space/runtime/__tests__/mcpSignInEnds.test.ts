import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpServerSpec } from '../mcp/configFile';
import { McpManager, SIGN_IN_WARNING_MS } from '../mcp/manager';
import { LoopbackOAuthProvider, TokenStore, tokenKey } from '../mcp/oauth';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Round six W6.4 (audit A3 F9, disproof D3 F9). A stored sign-in showed "connected" until a tool was refused. Its end is now saved with
// the sign-in, and a run says it before it starts when it ends soon and cannot renew itself. No network: the address refuses at once.

let scratch: string;
let root: string;
let store: TokenStore;
const originalTrust = process.env.CODOPTIC_TRUST_FILE;

const spec: HttpServerSpec = { transport: 'http', name: 'docs', scope: 'user', url: 'http://127.0.0.1:9/mcp', headers: {}, timeoutMs: 2000 };

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-ends-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  store = new TokenStore(path.join(scratch, 'home', 'mcp-tokens.json'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec), 'user');
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

async function managerWith(provider: LoopbackOAuthProvider): Promise<McpManager> {
  const manager = new McpManager({
    root,
    workspaceTrusted: true,
    servers: [spec],
    remote: { fetch: async () => { throw new Error('offline in tests'); }, authProvider: () => provider },
  });
  await manager.prepare();
  return manager;
}

describe('a sign-in that is about to end', () => {
  it('records when the sign-in ends, from the server\'s expires_in', async () => {
    const provider = new LoopbackOAuthProvider(store, tokenKey(root, 'docs'), new URL('http://127.0.0.1:1/callback'));
    await provider.saveTokens({ access_token: 'a', token_type: 'bearer', expires_in: 600 });
    const ends = await provider.signInEnds();
    expect(ends?.renewable).toBe(false);
    expect(ends && ends.at - Date.now()).toBeGreaterThan(590_000);
    expect(ends && ends.at - Date.now()).toBeLessThan(610_000);
  });

  it('is named before the run when it ends within ten minutes and cannot be renewed', async () => {
    const key = tokenKey(root, 'docs');
    const soon = new LoopbackOAuthProvider(store, key, new URL('http://127.0.0.1:1/callback'));
    await soon.saveTokens({ access_token: 'a', token_type: 'bearer', expires_in: 300 });
    const manager = await managerWith(soon);
    expect(manager.signInNotices().join('\n')).toContain('Sign-in for "docs" ends at');
    expect(manager.signInNotices().join('\n')).toContain('Tool servers');
    await manager.close();
  });

  it('is not named when it can be renewed, or ends later than the warning time', async () => {
    const key = tokenKey(root, 'docs');
    const renewable = new LoopbackOAuthProvider(store, key, new URL('http://127.0.0.1:1/callback'));
    await renewable.saveTokens({ access_token: 'a', token_type: 'bearer', expires_in: 300, refresh_token: 'r' });
    const first = await managerWith(renewable);
    expect(first.signInNotices().join('\n')).not.toContain('ends at');
    await first.close();

    const later = new LoopbackOAuthProvider(store, key, new URL('http://127.0.0.1:1/callback'));
    await later.saveTokens({ access_token: 'a', token_type: 'bearer', expires_in: SIGN_IN_WARNING_MS / 1000 + 600 });
    const second = await managerWith(later);
    expect(second.signInNotices().join('\n')).not.toContain('ends at');
    await second.close();
  });
});
