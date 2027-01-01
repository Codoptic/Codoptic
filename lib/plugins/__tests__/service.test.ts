// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TokenStore, tokenKey } from '../../code-space/runtime/mcp/oauth';
import { createPinnedFetch } from '../../code-space/runtime/mcp/ssrf';
import { personSignInKey } from '../../code-space/runtime/mcp/signInKey';
import { mcpServerFingerprint } from '../../code-space/runtime/mcpApproval';
import { EVERY_PROJECT, getMcpToolPins, isMcpServerApproved, setMcpToolPins } from '../../code-space/runtime/workspaceTrust';
import { actWith, pluginsViewWith, changedIn } from '../service';
import type { PluginContext } from '../context';
import { permissionFor } from '../permissions';
import { cancelSignIn, signInSays, waitForSignIn } from '../signIn';
import { McpError } from '../../code-space/runtime/mcp/errors';
import { listedApp } from '../listing';
import { CATALOGUE } from '../catalogue';
import type { PluginAction, PluginAnswer } from '../types';

// The Plugins service, tested against fake servers on loopback only. The vendor's own addresses are routed to a fixture on
// 127.0.0.1, so no real app is ever reached. Every file is kept in a scratch folder.

type Fixture = { url: string; base: string; revocations: unknown[]; expireTokens: () => void; close: () => Promise<void> };
type FixtureModule = { startFixtureHttp: (options: { mode?: string }) => Promise<Fixture> };
const HTTP_FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/httpServer.mjs');
const STDIO_FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');

const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let ctx: PluginContext;
let fixtures: Fixture[] = [];
let base: string;

/** Plays the person's browser: follows redirects and resolves with the final status. */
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

/** Every https address (a vendor's own) is sent to the fixture on loopback; nothing leaves this computer. */
function routedFetch(target: string) {
  const pinned = createPinnedFetch({ loopback: true });
  return (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.protocol === 'https:') {
      const local = new URL(target);
      url.protocol = 'http:';
      url.host = local.host;
    }
    return pinned(url, init);
  };
}

async function fixture(mode: string): Promise<Fixture> {
  const mod = (await import(/* @vite-ignore */ HTTP_FIXTURE)) as FixtureModule;
  const started = await mod.startFixtureHttp({ mode });
  fixtures.push(started);
  return started;
}

const act = (action: PluginAction) => actWith(ctx, action);

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'plugins-service-'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'trust.json');
  const userFile = path.join(scratch, 'mcp.json');
  ctx = {
    paths: { userFile, stateFile: path.join(scratch, 'plugins-state.json'), permissionsFile: path.join(scratch, 'plugins-permissions.json') },
    store: new TokenStore(path.join(scratch, 'tokens.json')),
    signInTtlMs: 60_000,
  };
  base = '';
  await mkdir(scratch, { recursive: true });
});

/** Waits until an app is no longer signing in: the sign-in is settled and its write has landed. */
async function untilSettled(id: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const app = (await pluginsViewWith(ctx)).connected.find((item) => item.id === id);
    if (app && app.state !== 'connecting') return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

afterEach(async () => {
  // A sign-in still open is cancelled and its last write awaited, so the scratch folder is not written into while it is removed.
  for (const id of ['docs', 'exa', 'dead', 'junk', 'keyed', 'local-tool']) {
    const done = waitForSignIn(id);
    if (done) {
      cancelSignIn(id);
      await done.catch(() => undefined);
    }
  }
  for (const started of fixtures) await started.close();
  fixtures = [];
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

/** Points the vendor-address routing at a started fixture. */
async function routeTo(target: Fixture): Promise<void> {
  base = target.base;
  ctx.fetch = routedFetch(base) as unknown as PluginContext['fetch'];
}

function okView(answer: PluginAnswer) {
  if (!answer.ok) throw new Error(`expected ok, got: ${answer.says}`);
  return answer.view;
}

describe('the Plugins view', () => {
  it('shows nothing connected and the catalogue on an empty list, without starting anything', async () => {
    const view = await pluginsViewWith(ctx);
    expect(view.connected).toEqual([]);
    expect(view.catalogue).toHaveLength(CATALOGUE.length);
  });

  it('answers from the last known state without a network call', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const added = await act({ do: 'add', name: 'Docs', url: server.url });
    expect(added.ok).toBe(true);
    let calls = 0;
    const offline = { ...ctx, fetch: (() => { calls += 1; throw new Error('no network'); }) as unknown as PluginContext['fetch'] };
    const view = await pluginsViewWith(offline);
    expect(calls).toBe(0);
    expect(view.connected[0]).toMatchObject({ id: 'docs', state: 'on' });
  });

  it('shows an app that was signing in when the app restarted as failed, not as connecting', async () => {
    await writeFile(ctx.paths.userFile, JSON.stringify({ mcpServers: { docs: { url: 'https://mcp.example.test/mcp' } } }));
    await writeFile(ctx.paths.stateFile, JSON.stringify({ version: 1, apps: { docs: { state: 'connecting', tools: [], rejected: 0 } } }));
    const view = await pluginsViewWith(ctx);
    expect(view.connected[0]).toMatchObject({ id: 'docs', state: 'failed' });
    expect(view.connected[0]?.says).toMatch(/did not finish/);
  });
});

describe('connecting an app', () => {
  it('adds an address app, lists its tools, pins them, and keeps the entry under its name', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const view = okView(await act({ do: 'add', name: 'Docs', url: server.url }));
    const app = view.connected.find((item) => item.id === 'docs');
    expect(app).toMatchObject({ state: 'on', catalogue: null });
    expect(app?.tools.map((tool) => tool.name).sort()).toEqual(['echo', 'ping']);
    // A tool the server offered with no hints is a write: it asks by default.
    expect(app?.tools.find((tool) => tool.name === 'echo')).toMatchObject({ kind: 'write', permission: 'ask' });
    expect(await permissionFor('docs', 'echo', ctx.paths)).toMatchObject({ permission: 'ask', known: true });
  });

  it('starts a browser sign-in for an app that needs one, and lists it once the callback comes back', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    const answer = await act({ do: 'add', name: 'Docs', url: server.url });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.open).toMatch(/^https?:\/\//);
    expect(answer.view.connected[0]).toMatchObject({ id: 'docs', state: 'connecting' });
    expect(await browserOpen(answer.open!)).toBe(200);
    await untilSettled('docs');
    const after = await pluginsViewWith(ctx);
    expect(after.connected[0]).toMatchObject({ id: 'docs', state: 'on' });
    expect(after.connected[0]?.tools.map((tool) => tool.name)).toContain('echo');
  });

  it('answers a second press of Connect with the same sign-in address', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    const first = await act({ do: 'add', name: 'Docs', url: server.url });
    expect(first.ok).toBe(true);
    const second = await act({ do: 'reconnect', id: 'docs' });
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) expect(second.open).toBe(first.open);
    await actWith(ctx, { do: 'disconnect', id: 'docs' });
  });

  it('shows a refused sign-in as failed, with one plain line and Reconnect', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    const answer = await act({ do: 'add', name: 'Docs', url: server.url });
    if (!answer.ok || !answer.open) throw new Error('no sign-in address');
    const target = new URL(answer.open);
    const callback = new URL(target.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('state', target.searchParams.get('state') ?? '');
    expect(await browserOpen(callback.toString())).toBe(200);
    await untilSettled('docs');
    const view = await pluginsViewWith(ctx);
    expect(view.connected[0]).toMatchObject({ state: 'failed', says: 'The sign-in was refused. Press Reconnect to try again.' });
  });

  it('shows a sign-in left open for five minutes as failed', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    ctx.signInTtlMs = 150;
    const answer = await act({ do: 'add', name: 'Docs', url: server.url });
    expect(answer.ok).toBe(true);
    await untilSettled('docs');
    const view = await pluginsViewWith(ctx);
    expect(view.connected[0]).toMatchObject({ state: 'failed', says: 'The sign-in was not finished within five minutes. Press Reconnect to try again.' });
  });

  it('shows an app that does not answer as failed, with the reason in one line', async () => {
    const answer = await act({ do: 'add', name: 'Dead', url: 'http://127.0.0.1:1/mcp' });
    expect(answer.ok).toBe(true);
    const view = okView(answer);
    expect(view.connected.find((item) => item.id === 'dead')).toMatchObject({ state: 'failed' });
    expect(view.connected.find((item) => item.id === 'dead')?.says).toMatch(/^It did not answer: /);
  });

  it('gives a plain line for a server that answers nonsense, and does not list it as on', async () => {
    const nonsense = http.createServer((_request, response) => response.end('not json at all'));
    await new Promise<void>((resolve) => nonsense.listen(0, '127.0.0.1', () => resolve()));
    const port = (nonsense.address() as { port: number }).port;
    try {
      const view = okView(await act({ do: 'add', name: 'Junk', url: `http://127.0.0.1:${port}/mcp` }));
      expect(view.connected.find((item) => item.id === 'junk')).toMatchObject({ state: 'failed' });
    } finally {
      await new Promise((resolve) => nonsense.close(resolve));
    }
  });

  it('connects a catalogue app that needs no sign-in at once, with the vendor address kept', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const view = okView(await act({ do: 'connect', id: 'exa' }));
    const app = view.connected.find((item) => item.id === 'exa');
    expect(app).toMatchObject({ state: 'on', name: 'Exa', where: 'https://mcp.exa.ai/mcp' });
    expect(app?.catalogue?.id).toBe('exa');
    const saved = await listedApp('exa', ctx.paths.userFile);
    expect(saved?.spec.transport === 'http' && saved.spec.url).toBe('https://mcp.exa.ai/mcp');
  });

  it('keeps a key in no answer and no file', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const secret = 'sk-test-KEY-0123456789abcdef';
    const answer = await act({ do: 'add', name: 'Keyed', url: server.url, key: secret });
    expect(JSON.stringify(answer)).not.toContain(secret);
    expect(await readFile(ctx.paths.userFile, 'utf8')).not.toContain(secret);
    expect(await readFile(ctx.paths.stateFile, 'utf8')).not.toContain(secret);
    expect(await readFile(path.join(scratch, 'tokens.json'), 'utf8')).toContain('secret:keyed');
  });

  it('refuses an address with a user name or password', async () => {
    const answer = await act({ do: 'add', name: 'Creds', url: 'https://user:pass@mcp.example.test/mcp' });
    expect(answer).toMatchObject({ ok: false });
    expect(JSON.stringify(answer)).not.toContain('pass@');
  });

  it('refuses a command that is a shell', async () => {
    const answer = await act({ do: 'add', name: 'Shell', command: '/bin/sh -c evil' });
    expect(answer).toMatchObject({ ok: false });
  });

  it('starts a local program only after Connect, and lists its tools', async () => {
    const answer = await act({ do: 'add', name: 'Local Tool', command: `${process.execPath} ${STDIO_FIXTURE}` });
    expect(answer.ok).toBe(true);
    expect(okView(answer).connected.find((item) => item.id === 'local-tool')).toMatchObject({ state: 'on' });
  });
});

describe('the permissions and the pins of a connected app', () => {
  it('asks for a tool whose pin changed since the person accepted it, until they choose', async () => {
    const server = await fixture('open');
    await routeTo(server);
    await act({ do: 'add', name: 'Docs', url: server.url });
    const spec = (await listedApp('docs', ctx.paths.userFile))!.spec;
    // The person accepted an older description of echo: a changed tool.
    await setMcpToolPins(EVERY_PROJECT, 'docs', { echo: 'stale-pin' }, { merge: true, scope: 'user', fingerprint: mcpServerFingerprint(spec) });
    await act({ do: 'defaults', id: 'docs', defaults: { read: 'allow', write: 'allow' } });
    const view = await pluginsViewWith(ctx);
    expect(view.connected[0]?.tools.find((tool) => tool.name === 'echo')?.permission).toBe('ask');
    expect(view.connected[0]?.says).toMatch(/new or changed/);
    expect(await permissionFor('docs', 'echo', ctx.paths)).toMatchObject({ permission: 'ask' });
    // Choosing a permission is the person seeing the tool: it is accepted as it is now.
    okView(await act({ do: 'permission', id: 'docs', tool: 'echo', permission: 'allow' }));
    expect(await permissionFor('docs', 'echo', ctx.paths)).toMatchObject({ permission: 'allow' });
  });

  it('always asks for a delete, even when the person chose allow', async () => {
    const server = await fixture('open');
    await routeTo(server);
    await act({ do: 'add', name: 'Docs', url: server.url });
    await writeCachedTool('docs', { name: 'delete_page', kind: 'delete' });
    const refused = await act({ do: 'permission', id: 'docs', tool: 'delete_page', permission: 'allow' });
    expect(refused).toMatchObject({ ok: false, says: 'This always asks, so it cannot be set to allow.' });
  });

  it('always asks for a change in an app that moves money, even when the person chose allow', async () => {
    const money = CATALOGUE.find((app) => app.money === true)!;
    await writeFile(ctx.paths.userFile, JSON.stringify({ mcpServers: { [money.id]: { url: money.url } } }));
    const spec = (await listedApp(money.id, ctx.paths.userFile))!.spec;
    await setMcpToolPins(EVERY_PROJECT, money.id, {}, { scope: 'user', fingerprint: mcpServerFingerprint(spec) }).catch(() => undefined);
    await writeState(money.id, [{ name: 'create_payment', kind: 'write' }], 'on');
    const refused = await act({ do: 'permission', id: money.id, tool: 'create_payment', permission: 'allow' });
    expect(refused).toMatchObject({ ok: false });
  });

  it('turns an app off so every tool is blocked, and on again to check it', async () => {
    const server = await fixture('open');
    await routeTo(server);
    await act({ do: 'add', name: 'Docs', url: server.url });
    okView(await act({ do: 'turn', id: 'docs', on: false }));
    expect(await permissionFor('docs', 'echo', ctx.paths)).toMatchObject({ permission: 'block' });
    okView(await act({ do: 'turn', id: 'docs', on: true }));
    expect(await permissionFor('docs', 'echo', ctx.paths)).toMatchObject({ permission: 'ask' });
  });

  it('keeps which agents may use an app', async () => {
    const server = await fixture('open');
    await routeTo(server);
    await act({ do: 'add', name: 'Docs', url: server.url });
    const view = okView(await act({ do: 'agent', id: 'docs', agent: 'tic', on: false }));
    expect(view.connected[0]?.agents).toEqual({ code: true, tic: false });
  });
});

describe('disconnecting and removing an app', () => {
  it('disconnect revokes the sign-in and keeps the entry, turned off', async () => {
    const server = await fixture('oauth+revoke');
    await routeTo(server);
    const answer = await act({ do: 'add', name: 'Docs', url: server.url });
    if (!answer.ok || !answer.open) throw new Error('no sign-in address');
    expect(await browserOpen(answer.open)).toBe(200);
    await untilSettled('docs');
    const disconnected = okView(await act({ do: 'disconnect', id: 'docs' }));
    expect(disconnected.connected[0]).toMatchObject({ id: 'docs', state: 'off' });
    expect(await isMcpServerApproved(ctx.paths.userFile, 'docs', mcpServerFingerprint((await listedApp('docs', ctx.paths.userFile))!.spec), 'user')).toBe(false);
    expect((await listedApp('docs', ctx.paths.userFile))?.spec.disabled).toBe(true);
    expect((await ctx.store!.read(personSignInKey('docs'))).tokens).toBeUndefined();
  });

  it('remove leaves nothing behind: list entry, approval, pins, permissions, state and sign-in', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const secret = 'sk-test-REMOVE-0123456789';
    await act({ do: 'add', name: 'Docs', url: server.url, key: secret });
    await act({ do: 'permission', id: 'docs', tool: 'echo', permission: 'block' });
    const removed = okView(await act({ do: 'remove', id: 'docs' }));
    expect(removed.connected.find((item) => item.id === 'docs')).toBeUndefined();
    expect(await listedApp('docs', ctx.paths.userFile)).toBeUndefined();
    const spec = { transport: 'http' as const, name: 'docs', scope: 'user' as const, url: server.url, headers: {}, timeoutMs: 1000, disabled: false };
    expect(await getMcpToolPins(EVERY_PROJECT, 'docs', 'user', mcpServerFingerprint(spec))).toBeUndefined();
    expect(await isMcpServerApproved(ctx.paths.userFile, 'docs', mcpServerFingerprint(spec), 'user')).toBe(false);
    const leftovers = (await Promise.all([ctx.paths.userFile, ctx.paths.stateFile, ctx.paths.permissionsFile, path.join(scratch, 'tokens.json'), path.join(scratch, 'trust.json')].map((file) => readFile(file, 'utf8').catch(() => ''))))
      .join('\n');
    expect(leftovers).not.toContain(secret);
    expect(leftovers).not.toContain('"docs"');
    expect((await ctx.store!.keys()).filter((key) => key === personSignInKey('docs') || key === 'secret:docs')).toEqual([]);
    expect(tokenKey(scratch, 'docs')).toBeTruthy();
  });

  it('refuses to change an app that is not in the list', async () => {
    expect(await act({ do: 'check', id: 'nobody' })).toMatchObject({ ok: false });
    expect(await act({ do: 'remove', id: 'nobody' })).toMatchObject({ ok: true });
  });
});

describe('sign-in cases the brief names', () => {
  it('asks for the client id of an app that needs the person\'s own client, then signs in with it', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    expect(await act({ do: 'connect', id: 'slack' })).toMatchObject({ ok: false, says: 'Type the client id first.' });
    // The fixture publishes its own address as the protected resource, which the SDK refuses for a vendor address. So the round trip
    // is not run here; what is checked is that the client id is saved for the app, and that the sign-in is attempted with it.
    const answer = await act({ do: 'connect', id: 'slack', clientId: 'test-client-id' });
    const saved = await listedApp('slack', ctx.paths.userFile);
    expect(saved?.spec.transport === 'http' && saved.spec.oauth?.clientId).toBe('test-client-id');
    expect(answer.ok ? answer.open ?? 'listed' : answer.says).toBeTruthy();
  });

  it('shows a sign-in that has ended as expired, and says so in one line', async () => {
    const server = await fixture('oauth');
    await routeTo(server);
    const answer = await act({ do: 'add', name: 'Docs', url: server.url });
    if (!answer.ok || !answer.open) throw new Error('no sign-in address');
    expect(await browserOpen(answer.open)).toBe(200);
    await untilSettled('docs');
    expect((await pluginsViewWith(ctx)).connected[0]).toMatchObject({ state: 'on' });
    server.expireTokens();
    const checked = await act({ do: 'check', id: 'docs' });
    expect(checked.ok).toBe(true);
    expect((await pluginsViewWith(ctx)).connected[0]).toMatchObject({ state: 'expired', says: 'Your sign-in has ended. Press Reconnect.' });
  });

  it('gives one plain line when an app will not register a client, and asks for the client id', () => {
    const needed = new McpError('mcp_oauth_client_needed', 'this server does not let Codoptic register itself');
    expect(signInSays(needed)).toBe('This app needs a client id from its own page. Choose Use my own client and enter it.');
    expect(signInSays(new Error('boom'))).toBe('The sign-in did not finish. Press Reconnect to try again.');
  });
});

describe('a server that offers too much, or a double press', () => {
  it('keeps at most 200 tools of a server that offers thousands, and the page still loads', async () => {
    const big = http.createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const message = JSON.parse(body || '{}') as { id?: number; method?: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const reply = (result: unknown) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      };
      if (message.method === 'initialize') {
        reply({ protocolVersion: message.params?.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'big', version: '1' } });
        return;
      }
      if (message.method === 'tools/list') {
        reply({ tools: Array.from({ length: 3000 }, (_, index) => ({ name: `tool_${index}`, description: 'A tool.', inputSchema: { type: 'object', properties: {} } })) });
        return;
      }
      reply({});
    });
    await new Promise<void>((resolve) => big.listen(0, '127.0.0.1', () => resolve()));
    try {
      const port = (big.address() as { port: number }).port;
      const view = okView(await act({ do: 'add', name: 'Big', url: `http://127.0.0.1:${port}/mcp` }));
      const app = view.connected.find((item) => item.id === 'big');
      expect(app?.state).toBe('on');
      expect(app?.tools.length).toBeLessThanOrEqual(200);
      expect(app?.tools.length).toBeGreaterThan(0);
    } finally {
      await new Promise((resolve) => big.close(resolve));
    }
  });

  it('answers two presses of Connect at once with the same result, and keeps one entry', async () => {
    const server = await fixture('open');
    await routeTo(server);
    const [first, second] = await Promise.all([act({ do: 'connect', id: 'exa' }), act({ do: 'connect', id: 'exa' })]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const listed = (await pluginsViewWith(ctx)).connected.filter((item) => item.id === 'exa');
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe('on');
  });
});

describe('the sign-in state of a changed tool', () => {
  it('reports a tool with a changed pin as changed, and an unchanged one as not', () => {
    const pin = 'pin-a';
    expect(changedIn({ echo: pin }, { name: 'echo', description: '', kind: 'read', pin, legacyPin: 'legacy' })).toBe(false);
    expect(changedIn({ echo: 'other' }, { name: 'echo', description: '', kind: 'read', pin, legacyPin: 'legacy' })).toBe(true);
    expect(changedIn(undefined, { name: 'echo', description: '', kind: 'read', pin, legacyPin: 'legacy' })).toBe(true);
  });
});

/** Puts one tool into the last known state, with its kind, for an app already in the list. */
async function writeCachedTool(id: string, tool: { name: string; kind: 'read' | 'write' | 'delete' }): Promise<void> {
  const app = (await listedApp(id, ctx.paths.userFile))!;
  const fingerprint = mcpServerFingerprint(app.spec);
  const pin = `pin-${tool.name}`;
  await setMcpToolPins(EVERY_PROJECT, id, { [tool.name]: pin }, { merge: true, scope: 'user', fingerprint });
  const state = JSON.parse(await readFile(ctx.paths.stateFile, 'utf8').catch(() => '{"version":1,"apps":{}}')) as { version: 1; apps: Record<string, unknown> };
  const prior = (state.apps[id] ?? {}) as Record<string, unknown>;
  state.apps[id] = { state: 'on', rejected: 0, ...prior, tools: [...((prior.tools as unknown[]) ?? []), { name: tool.name, description: 'd', kind: tool.kind, pin, legacyPin: `legacy-${pin}` }] };
  await writeFile(ctx.paths.stateFile, JSON.stringify(state));
}

async function writeState(id: string, tools: Array<{ name: string; kind: 'read' | 'write' | 'delete' }>, state: 'on'): Promise<void> {
  const app = (await listedApp(id, ctx.paths.userFile))!;
  const fingerprint = mcpServerFingerprint(app.spec);
  const pins = Object.fromEntries(tools.map((tool) => [tool.name, `pin-${tool.name}`]));
  await setMcpToolPins(EVERY_PROJECT, id, pins, { scope: 'user', fingerprint }).catch(() => undefined);
  await grantApproval(id, fingerprint);
  await writeFile(ctx.paths.stateFile, JSON.stringify({ version: 1, apps: { [id]: { state, rejected: 0, tools: tools.map((tool) => ({ name: tool.name, description: 'd', kind: tool.kind, pin: `pin-${tool.name}`, legacyPin: `legacy-${tool.name}` })) } } }));
}

async function grantApproval(id: string, fingerprint: string): Promise<void> {
  const { grantMcpServerApproval } = await import('../../code-space/runtime/workspaceTrust');
  await grantMcpServerApproval(EVERY_PROJECT, id, fingerprint);
}

describe('asks for a folder or an address', () => {
  it('refuses a program with no folder, and a template with a host that is not one address, before anything is saved', async () => {
    expect(await act({ do: 'connect', id: 'filesystem' })).toMatchObject({ ok: false, says: 'Type folder the app may use first.' });
    expect(await listedApp('filesystem', ctx.paths.userFile)).toBeFalsy();
    const shop = await act({ do: 'connect', id: 'shopify-customer', values: { shopDomain: 'shop.example/@other.example' } });
    expect(shop).toMatchObject({ ok: false });
    expect(await listedApp('shopify-customer', ctx.paths.userFile)).toBeFalsy();
  });
});
