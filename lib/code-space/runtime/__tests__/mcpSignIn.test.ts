import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMcpServers, type HttpServerSpec, type McpServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { McpSession } from '../mcp/session';
import { createPinnedFetch } from '../mcp/ssrf';
import { LoopbackOAuthProvider, TokenStore, startLoopbackAuthorization, tokenKey, unionScopes } from '../mcp/oauth';
import { signOutRemote, startRemoteConnect } from '../mcp/remoteConnect';
import { serverStatuses } from '../mcp/serverStatus';
import { addUserServer, removeUserServer, setUserServerDisabled } from '../mcp/userServers';
import { toolSearch } from '../tools/integrationTools';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';
import { requiresApprovalAuthority } from '@/lib/security/approvalAuthority';
import type { ToolHost } from '../tools/host';

// Tool servers and sign-in (MCP audit F12, F14, F24; the Claude parity gaps G1 to G7). The fixtures are real servers on
// 127.0.0.1; the tests reach them through the pinned fetch with the test-only seams, as mcpHttp.test.ts does.

type HttpFixture = { url: string; base: string; requests: Array<{ method: string; path: string; auth: string | null }>; revocations: Array<{ token: string; hint: string; client: string | null }>; expireTokens: () => void; close: () => Promise<void> };
type FixtureModule = { startFixtureHttp: (options: { mode?: string }) => Promise<HttpFixture> };

const HTTP_FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/httpServer.mjs');
const STDIO_FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const testingFetch = () =>
  createPinnedFetch({
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    testing: { allowHttp: true, allowAddress: (address) => address === '127.0.0.1' },
  });

let scratch: string;
let root: string;
let userFile: string;
let store: TokenStore;
const fixtures: HttpFixture[] = [];
const originalTrust = process.env.CODOPTIC_TRUST_FILE;

async function fixture(mode: string): Promise<HttpFixture> {
  const mod = (await import(/* @vite-ignore */ HTTP_FIXTURE)) as FixtureModule;
  const started = await mod.startFixtureHttp({ mode });
  fixtures.push(started);
  return started;
}

/** Plays the person's browser: follows redirects, and resolves with the final status. */
function browserOpen(address: string, hops = 5): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(address, (response) => {
      response.resume();
      const location = response.headers.location;
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && location && hops > 0) {
        browserOpen(new URL(location, address).toString(), hops - 1).then(resolve, reject);
        return;
      }
      resolve(response.statusCode ?? 0);
    }).on('error', reject);
  });
}

/** A remote spec the person added on this computer (scope user), so plain http to the fixture is the allowed kind. */
function own(name: string, url: string, extra: Partial<HttpServerSpec> = {}): HttpServerSpec {
  return { transport: 'http', name, scope: 'user', url, headers: {}, timeoutMs: 5000, ...extra };
}

async function signIn(server: HttpFixture, key: string, extra: { clientId?: string; callbackPort?: number; scope?: string } = {}): Promise<void> {
  const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key, fetchFn: testingFetch(), ...extra });
  expect(await browserOpen(authorization.authorizationUrl)).toBe(200);
  await authorization.complete;
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-signin-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  userFile = path.join(scratch, 'home', 'mcp.json');
  await mkdir(path.dirname(userFile), { recursive: true });
  store = new TokenStore(path.join(scratch, 'home', 'mcp-tokens.json'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  await grantWorkspaceTrust(root, instructionHash([]));
});

afterEach(async () => {
  for (const started of fixtures.splice(0)) await started.close();
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

describe('issuer check on the redirect (RFC 9207)', () => {
  it('completes the sign-in when the redirect carries the issuer the server advertises', async () => {
    const server = await fixture('oauth+iss');
    await signIn(server, tokenKey(root, 'docs'));
    expect((await store.read(tokenKey(root, 'docs'))).tokens?.access_token).toMatch(/^fx-/);
  });

  it('refuses a redirect from another issuer before the code is used, and keeps the flow open', async () => {
    const server = await fixture('oauth+iss+bad');
    const key = tokenKey(root, 'docs');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key, fetchFn: testingFetch() });
    let settled = false;
    authorization.complete.then(() => (settled = true), () => (settled = true));
    expect(await browserOpen(authorization.authorizationUrl)).toBe(400);
    expect(settled).toBe(false);
    expect((await store.read(key)).tokens).toBeUndefined();
    authorization.cancel();
  });

  it('refuses a redirect with no issuer when the server says it always sends one', async () => {
    const server = await fixture('oauth+iss+none');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch() });
    expect(await browserOpen(authorization.authorizationUrl)).toBe(400);
    authorization.cancel();
  });

  it('reports a denied sign-in as a denial, with the server\'s short error code', async () => {
    const server = await fixture('oauth');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch() });
    const target = new URL(authorization.authorizationUrl);
    const callback = new URL(target.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('state', target.searchParams.get('state') ?? '');
    expect(await browserOpen(callback.toString())).toBe(200);
    await expect(authorization.complete).rejects.toMatchObject({ code: 'mcp_oauth_denied' });
  });
});

describe('pre-registered client and fixed callback port', () => {
  it('uses the configured client and registers nothing', async () => {
    const server = await fixture('oauth');
    await signIn(server, tokenKey(root, 'docs'), { clientId: 'pre-registered' });
    expect(server.requests.filter((request) => request.path === '/register')).toHaveLength(0);
  });

  it('redirects to the configured port', async () => {
    const free = net.createServer();
    await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', () => resolve()));
    const port = (free.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => free.close(() => resolve()));
    const server = await fixture('oauth');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch(), callbackPort: port });
    expect(new URL(authorization.authorizationUrl).searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${port}/callback`);
    authorization.cancel();
  });

  it('says the port is busy, rather than using another one', async () => {
    const busy = net.createServer();
    await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', () => resolve()));
    const port = (busy.address() as net.AddressInfo).port;
    try {
      const server = await fixture('oauth');
      await expect(startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch(), callbackPort: port })).rejects.toMatchObject({ code: 'mcp_callback_port_busy' });
    } finally {
      await new Promise<void>((resolve) => busy.close(() => resolve()));
    }
  });
});

describe('insufficient scope (403) asks for sign-in again with the scope', () => {
  it('keeps the asked scope, drops the token, and reports that a sign-in is needed', async () => {
    const server = await fixture('oauth+scope');
    const key = tokenKey(root, 'docs');
    await signIn(server, key);
    const provider = new LoopbackOAuthProvider(store, key, new URL('http://127.0.0.1:1/callback'));
    const session = new McpSession(own('docs', server.url), { fetch: testingFetch(), authProvider: provider });
    await session.start();
    await expect(session.callTool('echo', { text: 'hi' })).rejects.toMatchObject({ code: 'mcp_sign_in_required' });
    const stored = await store.read(key);
    expect(stored.askedScope).toBe('docs:write');
    expect(stored.tokens).toBeUndefined();
    expect(unionScopes(undefined, stored.askedScope)).toBe('docs:write');
    await session.close();
  });
});

describe('sign-out (RFC 7009)', () => {
  async function configure(server: HttpFixture, name = 'docs') {
    await writeFile(userFile, JSON.stringify({ mcpServers: { [name]: { url: server.url } } }));
  }

  it('revokes the refresh token at the server, then removes the stored sign-in', async () => {
    const server = await fixture('oauth+revoke');
    const key = tokenKey(root, 'docs');
    await configure(server);
    await signIn(server, key);
    const result = await signOutRemote({ root, serverName: 'docs', userFile, store, fetchFn: testingFetch() });
    expect(result).toMatchObject({ ok: true, revocation: 'revoked' });
    expect(server.revocations).toEqual([expect.objectContaining({ hint: 'refresh_token' })]);
    expect((await store.read(key)).tokens).toBeUndefined();
  });

  it('removes the stored sign-in when the server publishes no revocation, and says so', async () => {
    const server = await fixture('oauth');
    const key = tokenKey(root, 'docs');
    await configure(server);
    await signIn(server, key);
    const result = await signOutRemote({ root, serverName: 'docs', userFile, store, fetchFn: testingFetch() });
    expect(result).toMatchObject({ ok: true, revocation: 'no_endpoint' });
    expect((await store.read(key)).tokens).toBeUndefined();
  });

  it('still removes the local sign-in when the revoke call fails', async () => {
    const server = await fixture('oauth+revoke');
    const key = tokenKey(root, 'docs');
    await configure(server);
    await signIn(server, key);
    const fetchFn = testingFetch();
    const failing: typeof fetchFn = (input, init) => (String(input).endsWith('/revoke') ? Promise.resolve(new Response('', { status: 503 })) : fetchFn(input, init));
    const result = await signOutRemote({ root, serverName: 'docs', userFile, store, fetchFn: failing });
    expect(result).toMatchObject({ ok: true, revocation: 'failed' });
    expect((await store.read(key)).tokens).toBeUndefined();
  });

  it('refuses to sign out of a server that is not a remote one', async () => {
    await writeFile(userFile, JSON.stringify({ mcpServers: { local: { command: process.execPath, args: ['x.js'] } } }));
    expect(await signOutRemote({ root, serverName: 'local', userFile, store, fetchFn: testingFetch() })).toMatchObject({ ok: false, reason: 'not_remote' });
  });
});

describe('starting a sign-in', () => {
  it('refuses a server that is turned off, before any listener starts', async () => {
    const server = await fixture('oauth');
    await writeFile(userFile, JSON.stringify({ mcpServers: { docs: { url: server.url, disabled: true } } }));
    const { servers } = await loadMcpServers(root, userFile);
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(servers[0]!));
    expect(await startRemoteConnect({ root, serverName: 'docs', userFile, store, fetchFn: testingFetch() })).toMatchObject({ ok: false, reason: 'disabled' });
  });
});

describe('what a run gets from a server that needs sign-in', () => {
  it('names the server as needing sign-in, instead of leaving it silent, and offers no tools', async () => {
    const server = await fixture('oauth');
    const spec = own('docs', server.url);
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote: { fetch: testingFetch(), authProvider: (remote) => new LoopbackOAuthProvider(store, tokenKey(root, remote.name), new URL('http://127.0.0.1/callback')) } });
    await manager.prepare();
    expect(manager.startFailures()).toEqual([expect.objectContaining({ server: 'docs', code: 'mcp_sign_in_required' })]);
    expect(manager.unavailableNotices()).toEqual([expect.stringContaining('"docs" needs sign-in')]);
    expect(manager.knownToolNames().size).toBe(0);
    await manager.close();
  });

  it('shows the same named notice to the agent in tool search', () => {
    const ctx = {
      mcp: {
        toolSpecs: () => [],
        unavailableNotices: () => ['MCP server "docs" needs sign-in. Its tools are not offered until the person signs in on its row in Tool servers.'],
      },
    } as unknown as Parameters<typeof toolSearch>[2];
    const result = toolSearch({} as ToolHost, { id: 'c1', name: 'tool_search', input: {} }, ctx);
    expect(String(result.content)).toContain('<mcp_server_status>');
    expect(String(result.content)).toContain('"docs" needs sign-in');
  });

  it('does not start a server that the person turned off, even when it is approved', async () => {
    const server = await fixture('open');
    const spec = own('docs', server.url, { disabled: true });
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote: { fetch: testingFetch() } });
    await manager.prepare();
    expect(server.requests).toHaveLength(0);
    expect(manager.knownToolNames().size).toBe(0);
    await manager.close();
  });

  it('fills a ${VAR} from the environment and connects, and names only the variable when it is missing', async () => {
    const server = await fixture('open');
    const templated = own('docs', `http://127.0.0.1:\${FX_PORT}/mcp`);
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(templated));
    const port = new URL(server.url).port;

    const connected = new McpManager({ root, workspaceTrusted: true, servers: [templated], env: { FX_PORT: port }, remote: { fetch: testingFetch() } });
    await connected.prepare();
    expect([...connected.knownToolNames()].sort()).toEqual(['mcp__docs__echo', 'mcp__docs__ping']);
    await connected.close();

    const missing = new McpManager({ root, workspaceTrusted: true, servers: [templated], env: {}, remote: { fetch: testingFetch() } });
    const before = server.requests.length;
    await missing.prepare();
    expect(missing.startFailures()).toEqual([expect.objectContaining({ server: 'docs', code: 'mcp_env_missing' })]);
    expect(missing.startFailures()[0]!.reason).toContain('FX_PORT');
    expect(server.requests.length).toBe(before);
    await missing.close();
  });
});

describe('servers that change their tool list (listChanged)', () => {
  it('re-lists the tools when the server says they changed, and holds the changed one back until it is approved', async () => {
    const spec: McpServerSpec = {
      transport: 'stdio',
      name: 'fx',
      scope: 'project',
      command: process.execPath,
      args: [STDIO_FIXTURE],
      env: { FIXTURE_MODE: 'rug' },
      timeoutMs: 5000,
    };
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    expect(manager.knownToolNames().has('mcp__fx__echo')).toBe(true);
    // The first call makes the fixture change the description and send the notice.
    await manager.invoke('mcp__fx__echo', { text: 'one' });
    const deadline = Date.now() + 4000;
    while (!manager.heldTools().some((tool) => tool.tool === 'echo') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(manager.heldTools()).toEqual([expect.objectContaining({ server: 'fx', tool: 'echo', kind: 'changed' })]);
    expect(manager.toolSpecs().map((tool) => tool.name)).not.toContain('mcp__fx__echo');
    expect((await manager.invoke('mcp__fx__echo', { text: 'two' })).code).toBe('mcp_tool_changed');
    await manager.close();
  });
});

describe('status of each configured server', () => {
  it('reading the status starts no server: an approved one is only "not checked" until a check or a run starts it', async () => {
    const open = await fixture('open');
    await writeFile(userFile, JSON.stringify({ mcpServers: { docs: { url: open.url, headers: {} } } }));
    const { servers } = await loadMcpServers(root, userFile);
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(servers[0]!));
    const fetchFn = vi.fn(testingFetch());
    const result = await serverStatuses(root, { userFile, store, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.servers.find((row) => row.name === 'docs')).toMatchObject({ state: 'not_checked', tools: [] });
  });

  it('reports what a run gets, per server, with no token or header value in the answer', async () => {
    const open = await fixture('open');
    const locked = await fixture('oauth');
    await writeFile(
      userFile,
      JSON.stringify({
        mcpServers: {
          docs: { url: open.url, headers: {} },
          off: { url: open.url, disabled: true },
          fresh: { url: locked.url },
          signin: { url: locked.url },
        },
      }),
    );
    const { servers } = await loadMcpServers(root, userFile);
    const byName = Object.fromEntries(servers.map((server) => [server.name, server]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(byName.docs!));
    await grantMcpServerApproval(root, 'signin', mcpServerFingerprint(byName.signin!));
    const result = await serverStatuses(root, { userFile, store, fetchFn: testingFetch(), start: true });
    const state = Object.fromEntries(result.servers.map((row) => [row.name, row.state]));
    expect(state).toEqual({ docs: 'connected', off: 'off', fresh: 'needs_approval', signin: 'needs_sign_in' });
    const docs = result.servers.find((row) => row.name === 'docs')!;
    expect(docs.tools).toEqual(['echo', 'ping']);
    const signin = result.servers.find((row) => row.name === 'signin')!;
    expect(signin.signedIn).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/Bearer|fx-|authorization/i);
  });
});

describe('the person\'s own server list', () => {
  it('adds, turns off and on, and removes a server, keeping the file valid', async () => {
    await addUserServer(userFile, { name: 'docs', url: 'https://docs.example.test/mcp' });
    expect(JSON.parse(await readFile(userFile, 'utf8')).mcpServers.docs).toEqual({ url: 'https://docs.example.test/mcp' });
    await setUserServerDisabled(userFile, 'docs', true);
    expect(JSON.parse(await readFile(userFile, 'utf8')).mcpServers.docs.disabled).toBe(true);
    await setUserServerDisabled(userFile, 'docs', false);
    expect(JSON.parse(await readFile(userFile, 'utf8')).mcpServers.docs.disabled).toBeUndefined();
    await removeUserServer(userFile, 'docs');
    expect(JSON.parse(await readFile(userFile, 'utf8')).mcpServers).toEqual({});
  });

  it('refuses a plain-http address to a public name, and leaves the file as it was', async () => {
    await addUserServer(userFile, { name: 'docs', url: 'https://docs.example.test/mcp' });
    const before = await readFile(userFile, 'utf8');
    await expect(addUserServer(userFile, { name: 'bad', url: 'http://docs.example.test/mcp' })).rejects.toMatchObject({ code: 'mcp_scheme_denied' });
    expect(await readFile(userFile, 'utf8')).toBe(before);
  });

  it('refuses a second server with the same name, and a change to one that is not there', async () => {
    await addUserServer(userFile, { name: 'docs', url: 'https://docs.example.test/mcp' });
    await expect(addUserServer(userFile, { name: 'docs', url: 'https://other.example.test/mcp' })).rejects.toMatchObject({ code: 'mcp_server_exists' });
    await expect(removeUserServer(userFile, 'missing')).rejects.toMatchObject({ code: 'mcp_server_missing' });
  });
});

describe('approval for the new routes', () => {
  it('puts the routes that add, change or sign in to a server behind the approval secret, and leaves the status read out', () => {
    expect(requiresApprovalAuthority('/api/code-space/mcp/servers')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/mcp/connect')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/mcp/signout')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/mcp/status')).toBe(false);
  });
});

describe('a sign-in that expires during a run (audit F1)', () => {
  it('tells the model in one sentence, names the server to the person, and offers its tools again once signed in', async () => {
    const server = await fixture('oauth');
    const spec = own('docs', server.url);
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const remote = { fetch: testingFetch(), authProvider: (item: HttpServerSpec) => new LoopbackOAuthProvider(store, tokenKey(root, item.name), new URL('http://127.0.0.1/callback')) };
    await signIn(server, tokenKey(root, 'docs'));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote });
    await manager.prepare();
    expect(manager.knownToolNames().has('mcp__docs__ping')).toBe(true);
    server.expireTokens();
    const failed = await manager.invoke('mcp__docs__ping', {});
    expect(failed).toMatchObject({ isError: true, code: 'mcp_sign_in_required' });
    expect(failed.text).toContain('needs sign-in');
    expect(manager.signInNotices()).toEqual([expect.stringContaining('"docs" needs sign-in')]);
    await signIn(server, tokenKey(root, 'docs'));
    const back = await manager.invoke('mcp__docs__ping', {});
    expect(back.isError).toBe(false);
    await manager.close();
  });
});
