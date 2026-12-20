import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseMcpConfig, type HttpServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { createPinnedFetch } from '../mcp/ssrf';
import { LoopbackOAuthProvider, TokenStore, startLoopbackAuthorization, tokenKey } from '../mcp/oauth';
import { McpSession } from '../mcp/session';
import { startRunMcp } from '../mcp/runtime';
import { mcpServerFingerprint } from '../mcpApproval';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Remote MCP servers (MCP audit F12, F13, F14). The fixture is a real streamable HTTP server on 127.0.0.1; the tests
// reach it through the pinned fetch with the test-only seams, because production refuses loopback and plain http.
type FixtureModule = { startFixtureHttp: (options: { mode?: string }) => Promise<{ url: string; base: string; requests: Array<{ method: string; path: string; auth: string | null }>; close: () => Promise<void> }> };

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/httpServer.mjs');
const testingFetch = () =>
  createPinnedFetch({
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    testing: { allowHttp: true, allowAddress: (address) => address === '127.0.0.1' },
  });

let scratch: string;
let root: string;
let store: TokenStore;
let fixture: Awaited<ReturnType<FixtureModule['startFixtureHttp']>> | undefined;

async function startFixture(mode: string) {
  const mod = (await import(/* @vite-ignore */ FIXTURE)) as FixtureModule;
  fixture = await mod.startFixtureHttp({ mode });
  return fixture;
}

/** Plays the user's browser: follows redirects with node's http, so the page's cross-origin rules do not apply. */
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

function remote(name: string, url: string, headers: Record<string, string> = {}): HttpServerSpec {
  return { transport: 'http', name, scope: 'project', url, headers, timeoutMs: 5000 };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-http-'));
  root = path.join(scratch, 'repo');
  store = new TokenStore(path.join(scratch, 'home', 'mcp-tokens.json'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
});

afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
  delete process.env.CODOPTIC_TRUST_FILE;
  await rm(scratch, { recursive: true, force: true });
});

describe('configuration for remote servers (F13)', () => {
  it('refuses a remote URL that is not https', () => {
    const result = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { url: 'http://docs.example/mcp' } } }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('mcp_scheme_denied');
  });

  it('refuses a header value that would split a request line', () => {
    const result = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { url: 'https://docs.example/mcp', headers: { 'x-a': 'b\r\nX-Evil: 1' } } } }));
    expect(result.ok).toBe(false);
  });
});

describe('remote servers over streamable HTTP (F13)', () => {
  it('lists and calls the tools of an open remote server once it is approved', async () => {
    const server = await startFixture('open');
    const spec = remote('docs', server.url, { 'x-test': 'value' });
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote: { fetch: testingFetch() } });
    await manager.prepare();
    expect([...manager.knownToolNames()].sort()).toEqual(['mcp__docs__echo', 'mcp__docs__ping']);
    const echoed = await manager.invoke('mcp__docs__echo', { text: 'hello' });
    expect(echoed.text).toBe('hello');
    expect(echoed.isError).toBe(false);
    await manager.close();
  });

  it('does not start a remote server before it is approved', async () => {
    const server = await startFixture('open');
    const spec = remote('docs', server.url);
    await grantWorkspaceTrust(root, instructionHash([]));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote: { fetch: testingFetch() } });
    await manager.prepare();
    expect(server.requests).toHaveLength(0);
    expect(manager.knownToolNames().size).toBe(0);
    await manager.close();
  });

  it('shows the approval card the origin and the header names, never a header value', async () => {
    const server = await startFixture('open');
    const spec = remote('docs', server.url, { authorization: 'Bearer SECRET-VALUE-123456' });
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], remote: { fetch: testingFetch() } });
    await manager.prepare();
    const card = manager.approvalCard('docs');
    expect(card).toContain(new URL(server.url).origin);
    expect(card).toContain('authorization');
    expect(card).not.toContain('SECRET-VALUE-123456');
    await manager.close();
  });

  it('refuses a remote server whose host resolves to a private address, without contacting it (F13)', async () => {
    const spec = remote('docs', 'https://mcp.example/mcp');
    const session = new McpSession(spec, {
      fetch: createPinnedFetch({ lookup: async () => [{ address: '10.0.0.5', family: 4 }] }),
    });
    await expect(session.start()).rejects.toMatchObject({ code: 'mcp_address_denied' });
    await session.close();
  });
});

describe('OAuth for remote servers (F12, F14)', () => {
  it('asks for authorisation when no token exists, and sends no request with a token', async () => {
    const server = await startFixture('oauth');
    const spec = remote('docs', server.url);
    const provider = new LoopbackOAuthProvider(store, tokenKey(root, 'docs'), new URL('http://127.0.0.1:1/callback'));
    const session = new McpSession(spec, { fetch: testingFetch(), authProvider: provider });
    await expect(session.start()).rejects.toThrow();
    expect(server.requests.filter((request) => request.auth)).toHaveLength(0);
    await session.close();
  });

  it('completes the login through the SDK PKCE flow and then uses the stored token', async () => {
    const server = await startFixture('oauth');
    const key = tokenKey(root, 'docs');
    const authorization = await startLoopbackAuthorization({
      serverUrl: server.url,
      store,
      key,
      fetchFn: testingFetch(),
    });
    expect(authorization.authorizationUrl).toContain('/authorize');
    // The user's browser opens the address. The fixture redirects to the loopback listener, which takes the callback.
    expect(await browserOpen(authorization.authorizationUrl)).toBe(200);
    await authorization.complete;
    const stored = await store.read(key);
    expect(stored.tokens?.access_token).toMatch(/^fx-/);

    const provider = new LoopbackOAuthProvider(store, key, new URL('http://127.0.0.1:1/callback'));
    const session = new McpSession(remote('docs', server.url), { fetch: testingFetch(), authProvider: provider });
    await session.start();
    const { tools } = await session.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['echo', 'ping']);
    const sentWithToken = server.requests.filter((request) => request.auth === `Bearer ${stored.tokens?.access_token}`);
    expect(sentWithToken.length).toBeGreaterThan(0);
    await session.close();
  });

  it('refuses a callback whose state does not match with a 400, and the flow stays open for the real one (QA pass 3 X-12)', async () => {
    const server = await startFixture('oauth');
    const key = tokenKey(root, 'docs');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key, fetchFn: testingFetch() });
    const redirect = new URL(new URL(authorization.authorizationUrl).searchParams.get('redirect_uri') ?? '');
    redirect.searchParams.set('code', 'anything');
    redirect.searchParams.set('state', 'not-the-issued-state');
    // Another program or page sends a wrong state first, twice. Each is refused and neither ends the authorisation.
    expect(await browserOpen(redirect.toString())).toBe(400);
    expect(await browserOpen(redirect.toString())).toBe(400);
    expect((await store.read(key)).tokens).toBeUndefined();
    // The real callback still arrives and completes the login.
    expect(await browserOpen(authorization.authorizationUrl)).toBe(200);
    await authorization.complete;
    expect((await store.read(key)).tokens?.access_token).toMatch(/^fx-/);
  });

  it('a wrong state does not extend the time limit: the flow still gives up when it expires', async () => {
    const server = await startFixture('oauth');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch(), ttlMs: 400 });
    const redirect = new URL(new URL(authorization.authorizationUrl).searchParams.get('redirect_uri') ?? '');
    redirect.searchParams.set('code', 'x');
    redirect.searchParams.set('state', 'wrong');
    expect(await browserOpen(redirect.toString())).toBe(400);
    await expect(authorization.complete).rejects.toMatchObject({ code: 'mcp_oauth_expired' });
  });

  it('accepts a state once: a second callback with the same state is refused', async () => {
    const server = await startFixture('oauth');
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key: tokenKey(root, 'docs'), fetchFn: testingFetch() });
    const redirect = new URL(new URL(authorization.authorizationUrl).searchParams.get('redirect_uri') ?? '');
    const state = new URL(authorization.authorizationUrl).searchParams.get('state') ?? '';
    const callbackUrl = `${redirect.origin}${redirect.pathname}?code=bad&state=${encodeURIComponent(state)}`;
    await browserOpen(callbackUrl).catch(() => undefined);
    await authorization.complete.catch(() => undefined);
    // The listener closed after the first callback, so a second one cannot reach the flow at all.
    await expect(browserOpen(callbackUrl)).rejects.toThrow();
  });

  it('gives up after the time limit, and closes the listener', async () => {
    const server = await startFixture('oauth');
    const authorization = await startLoopbackAuthorization({
      serverUrl: server.url,
      store,
      key: tokenKey(root, 'docs'),
      fetchFn: testingFetch(),
      ttlMs: 50,
    });
    await expect(authorization.complete).rejects.toMatchObject({ code: 'mcp_oauth_expired' });
  });

  it('keeps one server\'s tokens away from another server with the same root', () => {
    expect(tokenKey(root, 'docs')).not.toBe(tokenKey(root, 'other'));
    expect(tokenKey(root, 'docs')).not.toBe(tokenKey(path.join(root, 'elsewhere'), 'docs'));
  });
});

describe('a run uses the tokens the person authorised (QA pass 3 X-05)', () => {
  async function authorise(server: { url: string }, key: string) {
    const authorization = await startLoopbackAuthorization({ serverUrl: server.url, store, key, fetchFn: testingFetch() });
    expect(await browserOpen(authorization.authorizationUrl)).toBe(200);
    await authorization.complete;
    return (await store.read(key)).tokens?.access_token as string;
  }

  it('starts an OAuth server with the stored token, so its tools appear in the run', async () => {
    const server = await startFixture('oauth');
    const spec = remote('docs', server.url);
    const token = await authorise(server, tokenKey(root, 'docs'));
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const { manager } = await startRunMcp(root, true, undefined, { fetch: testingFetch(), tokenStore: store, servers: [spec] });
    expect([...manager.knownToolNames()].sort()).toEqual(['mcp__docs__echo', 'mcp__docs__ping']);
    expect(server.requests.some((request) => request.auth === `Bearer ${token}`)).toBe(true);
    const echoed = await manager.invoke('mcp__docs__echo', { text: 'via token' });
    expect(echoed.text).toBe('via token');
    await manager.close();
  });

  it('with no stored token the server gives no tools and no request carries a bearer', async () => {
    const server = await startFixture('oauth');
    const spec = remote('docs', server.url);
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(spec));
    const { manager } = await startRunMcp(root, true, undefined, { fetch: testingFetch(), tokenStore: store, servers: [spec] });
    expect([...manager.knownToolNames()]).toEqual([]);
    expect(server.requests.filter((request) => request.auth)).toHaveLength(0);
    await manager.close();
  });

  it('a token stored for one server is not sent to another server', async () => {
    const server = await startFixture('oauth');
    const token = await authorise(server, tokenKey(root, 'docs'));
    const other = remote('other', server.url);
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'other', mcpServerFingerprint(other));
    const { manager } = await startRunMcp(root, true, undefined, { fetch: testingFetch(), tokenStore: store, servers: [other] });
    expect([...manager.knownToolNames()]).toEqual([]);
    expect(server.requests.some((request) => request.auth === `Bearer ${token}`)).toBe(false);
    await manager.close();
  });
});

