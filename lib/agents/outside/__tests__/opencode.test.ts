// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { opencodeAgent, permissionRules } from '../opencode';
import type { OutsideAccess, OutsideSession, OutsideSignal } from '../types';

/**
 * A stand-in for `opencode serve`: the same routes and event frames the adapter reads (from the installed build's OpenAPI
 * document), with scripted replies. It logs every request and the environment keys it was started with.
 */
const FAKE_SERVE = `
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
const log = (entry) => appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + '\\n');
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('opencode v2.5.1'); process.exit(0); }
if (argv.includes('auth') && argv.includes('list')) { log({ argv }); console.log(process.env.FAKE_ACCOUNTS ?? '[]'); process.exit(0); }
const port = Number(argv[argv.indexOf('--port') + 1]);
const expected = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
log({ argv, keys: Object.keys(process.env).filter((name) => /KEY/.test(name)) });
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
log({ grandchild: grandchild.pid });
// The grandchild is this server's own: when the server exits (a crash too), it is stopped by its exact number, so none is left behind.
process.on('exit', () => { try { process.kill(grandchild.pid, 'SIGKILL'); } catch { /* already gone */ } });
const sessions = new Set();
const subscribers = new Set();
const active = new Map();
const continuation = new Map();
let counter = 0;
const push = (type, data, id) => {
  const frame = 'data: ' + JSON.stringify({ id: id ?? 'evt' + (++counter), created: Date.now(), type, data }) + '\\n\\n';
  for (const res of subscribers) res.write(frame);
};
const stepEnded = (sid, id, input, output, read, cost) => push('session.step.ended', { sessionID: sid, assistantMessageID: 'msg1', finish: 'stop', tokens: { input, output, reasoning: 0, cache: { read, write: 0 } }, cost }, id);
const scenario = (sid, text) => {
  const say = (type, data = {}) => push(type, { sessionID: sid, ...data });
  const end = () => { active.delete(sid); say('session.execution.succeeded'); };
  say('session.execution.started');
  if (text === 'basic') {
    say('session.step.started', { assistantMessageID: 'msg1', model: { id: 'm1', providerID: 'fake' } });
    say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'Hello ' });
    say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 1, delta: 'there' });
    say('session.tool.input.started', { assistantMessageID: 'msg1', id: 'c1', name: 'read' });
    say('session.tool.called', { assistantMessageID: 'msg1', id: 'c1', input: { path: 'a' } });
    say('session.tool.success', { assistantMessageID: 'msg1', id: 'c1', content: [{ type: 'text', text: 'file body' }] });
    stepEnded(sid, 'evt-step-1', 10, 4, 2, 0.01);
    stepEnded(sid, 'evt-step-1', 10, 4, 2, 0.01);
    stepEnded(sid, 'evt-step-2', 5, 3, 0, 0.02);
    return end();
  }
  if (text === 'long' || text === 'long-nosteer') {
    active.set(sid, text);
    say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'working' });
    return setTimeout(() => active.has(sid) && (say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 1, delta: ' more' }), end()), 300);
  }
  if (text === 'hang') {
    active.set(sid, text);
    return say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'start' });
  }
  if (text === 'ask') {
    say('permission.asked', { id: 'per_1', sessionID: sid, action: 'shell', resources: ['rm -rf build'], save: [], metadata: {}, message: 'Run it?' });
    return continuation.set(sid, () => { say('session.text.delta', { assistantMessageID: 'msg2', ordinal: 0, delta: 'answered' }); end(); });
  }
  if (text === 'question') {
    const form = { id: 'frm_1', sessionID: sid, title: 'Pick a name', fields: [{ key: 'name', type: 'string', title: 'Name', required: true }] };
    push('form.created', { form });
    return continuation.set(sid, (reply) => { say('session.text.delta', { assistantMessageID: 'msg3', ordinal: 0, delta: reply ? 'got' : '' }); end(); });
  }
  if (text === 'err429') return say('session.execution.failed', { error: { type: 'rate', message: 'Too many', status: 429 } }), active.delete(sid);
  if (text === 'err503') return say('session.execution.failed', { error: { type: 'api', message: 'Down', status: 503 } }), active.delete(sid);
  if (text === 'junk') {
    for (const res of subscribers) res.write('data: not json at all\\n\\n');
    say('mystery.event', { anything: 1 });
    say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'ok' });
    return end();
  }
  if (text === 'crash') {
    say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'partial' });
    return setTimeout(() => process.exit(3), 50);
  }
  say('session.text.delta', { assistantMessageID: 'msg1', ordinal: 0, delta: 'echo: ' + text });
  return end();
};
const http_ = http.createServer(async (req, res) => {
  const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.headers.authorization !== expected) return reply(401, { _tag: 'UnauthorizedError', message: 'Authentication required' });
  const url = new URL(req.url, 'http://x');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : undefined;
  log({ method: req.method, path: url.pathname + url.search, body });
  // /api/session/{id}/{action}/...: the id is parts[2], the action parts[3]. Ids this server made count as existing.
  const parts = url.pathname.split('/').filter(Boolean);
  const sid = parts[2];
  if (req.method === 'GET' && url.pathname === '/api/info') return reply(200, { version: '2.5.1', pid: process.pid, urls: [], paths: { tmp: '/tmp' } });
  if (req.method === 'GET' && url.pathname === '/api/event') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ id: 'evt0', type: 'server.connected', data: {} }) + '\\n\\n');
    subscribers.add(res);
    req.on('close', () => subscribers.delete(res));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/session') {
    const id = 'ses_fake' + (++counter);
    sessions.add(id);
    return reply(200, { data: { id, title: body?.title, permissions: body?.permissions ?? [], agent: body?.agent, location: body?.location } });
  }
  if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'session' && parts.length === 3) return sid.startsWith('ses_fake') || sessions.has(sid) ? reply(200, { data: { id: sid } }) : reply(404, { _tag: 'SessionNotFoundError', message: 'Session not found' });
  if (req.method === 'POST' && parts[1] === 'session' && parts[3] === 'prompt') {
    if (body?.text === 'auth') return reply(401, { _tag: 'UnauthorizedError', message: 'Sign in' });
    if (body?.delivery === 'steer' && active.get(sid) === 'long-nosteer') return reply(409, { _tag: 'ConflictError', message: 'Not steerable' });
    setImmediate(() => scenario(sid, body?.text ?? ''));
    return reply(200, { data: { id: 'msg_' + (++counter) } });
  }
  if (req.method === 'POST' && parts[3] === 'interrupt') {
    const was = active.delete(sid);
    if (was) push('session.execution.interrupted', { sessionID: sid, reason: 'user' });
    return reply(200, { interrupted: was });
  }
  if (req.method === 'POST' && parts[3] === 'permission' && parts[5] === 'reply') {
    reply(200, {});
    push('permission.replied', { sessionID: sid, requestID: parts[4], reply: body?.decision });
    const next = continuation.get(sid);
    continuation.delete(sid);
    return next?.(body);
  }
  if (req.method === 'POST' && parts[3] === 'form' && parts[5] === 'reply') {
    reply(200, {});
    const next = continuation.get(sid);
    continuation.delete(sid);
    return next?.(body?.answer);
  }
  if (req.method === 'DELETE' && parts[3] === 'form') {
    reply(200, {});
    const next = continuation.get(sid);
    continuation.delete(sid);
    return next?.(undefined);
  }
  if (req.method === 'GET' && url.pathname === '/api/model') return reply(200, { data: [{ id: 'm1', modelID: 'm1', providerID: 'fake', name: 'Model One' }] });
  if (req.method === 'GET' && url.pathname === '/api/experimental/usage/limits') return reply(200, { location: { directory: url.searchParams.get('location[directory]') }, data: process.env.FAKE_LIMITS ? JSON.parse(process.env.FAKE_LIMITS) : null });
  return reply(404, { message: 'no route' });
});
http_.listen(port, '127.0.0.1');
`;

let dir: string;
let logFile: string;
const sessions: OutsideSession[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'opencode-'));
  logFile = path.join(dir, 'log.jsonl');
  await writeFile(logFile, '');
  await writeFile(path.join(dir, 'serve.mjs'), FAKE_SERVE);
  vi.stubEnv('FAKE_LOG', logFile);
});

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const agent = () => opencodeAgent({ command: process.execPath, lead: [path.join(dir, 'serve.mjs')] });

async function logged(): Promise<Array<Record<string, unknown>>> {
  return (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function open(extra: { access?: OutsideAccess; readOnly?: boolean; resume?: string; signal?: AbortSignal } = {}) {
  const signals: OutsideSignal[] = [];
  const session = await agent().open({ cwd: dir, access: 'guarded', ...extra, onSignal: (signal) => signals.push(signal) });
  sessions.push(session);
  return { session, signals };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the OpenCode adapter', () => {
  it('reads a turn with text, a tool and usage, and sends one usage record for the reply', async () => {
    const { session, signals } = await open({ access: 'full' });
    const turn = await session.send('basic');
    expect(turn).toEqual({ end: 'done', text: 'Hello there' });
    expect(signals.filter((signal) => signal.type === 'text')).toEqual([
      { type: 'text', text: 'Hello ', newMessage: true },
      { type: 'text', text: 'there' },
    ]);
    expect(signals).toContainEqual({ type: 'tool_start', id: 'c1', tool: 'read', input: { path: 'a' } });
    expect(signals).toContainEqual({ type: 'tool_end', id: 'c1', output: 'file body', failed: false });
    const usage = signals.filter((signal) => signal.type === 'usage');
    expect(usage).toHaveLength(1);
    // Two model calls counted once each; a repeated event with the same id is not counted again.
    expect(usage[0]).toMatchObject({ type: 'usage', usage: { inputTokens: 17, outputTokens: 7, cachedTokens: 2, model: 'fake/m1' } });
    // The cost it sends is a list price, which a plan or a free model never charges.
    expect(usage[0]).not.toHaveProperty('usage.usd');
  });

  it('keeps a session already on the server when it is resumed, and makes a new one when it is not', async () => {
    const first = await open();
    const id = first.signals.find((signal) => signal.type === 'session');
    expect(id).toBeDefined();
    const sid = (id as { id: string }).id;
    await first.session.close();
    sessions.splice(sessions.indexOf(first.session), 1);

    const again = await open({ resume: sid });
    expect(again.signals).toEqual([{ type: 'session', id: sid }]);
    const unknown = await open({ resume: 'ses_gone' });
    expect(unknown.signals).toEqual([{ type: 'session', id: expect.stringMatching(/^ses_fake/) }]);
    const creates = (await logged()).filter((entry) => entry.method === 'POST' && entry.path === '/api/session');
    expect(creates).toHaveLength(2);
  });

  it('takes a message during a turn as steered, or holds it as next when the program will not steer', async () => {
    const { session } = await open();
    const running = session.send('long');
    await vi.waitFor(async () => expect((await logged()).some((entry) => (entry.body as { text?: string } | undefined)?.text === 'long')).toBe(true));
    await expect(session.steer('one more thing')).resolves.toBe('now');
    await expect(running).resolves.toMatchObject({ end: 'done' });

    const holding = await open();
    const second = holding.session.send('long-nosteer');
    await vi.waitFor(async () => expect((await logged()).some((entry) => (entry.body as { text?: string } | undefined)?.text === 'long-nosteer')).toBe(true));
    await expect(holding.session.steer('held')).resolves.toBe('next');
    await expect(second).resolves.toMatchObject({ end: 'done' });
    await expect(session.steer('nothing running')).resolves.toBe('next');
  });

  it('stops a turn on interrupt and asks the program to stop', async () => {
    const { session } = await open();
    const running = session.send('hang');
    await vi.waitFor(async () => expect((await logged()).some((entry) => String(entry.path).endsWith('/prompt'))).toBe(true));
    await session.interrupt();
    await expect(running).resolves.toEqual({ end: 'stopped', text: 'start' });
    expect((await logged()).some((entry) => String(entry.path).endsWith('/interrupt'))).toBe(true);
  });

  it('stops a turn when the abort signal fires', async () => {
    const controller = new AbortController();
    const { session } = await open({ signal: controller.signal });
    const running = session.send('hang');
    await vi.waitFor(async () => expect((await logged()).some((entry) => String(entry.path).endsWith('/prompt'))).toBe(true));
    controller.abort();
    await expect(running).resolves.toMatchObject({ end: 'stopped' });
  });

  it('answers a permission request as once when allowed, and as rejected with the reason when refused', async () => {
    const { session, signals } = await open();
    const running = session.send('ask');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    expect(signals).toContainEqual({
      type: 'ask',
      ask: { id: 'per_1', kind: 'permission', title: 'Allow shell?', detail: 'Run it?', options: ['once', 'always', 'reject'] },
    });
    await session.answer('per_1', { allow: true });
    await expect(running).resolves.toEqual({ end: 'done', text: 'answered' });

    const refused = await open();
    const second = refused.session.send('ask');
    await vi.waitFor(() => expect(refused.signals.some((signal) => signal.type === 'ask')).toBe(true));
    await refused.session.answer('per_1', { allow: false, text: 'not that' });
    await expect(second).resolves.toMatchObject({ end: 'done' });
    const replies = (await logged()).filter((entry) => String(entry.path).includes('/permission/per_1/reply')).map((entry) => entry.body);
    expect(replies).toEqual([{ decision: 'once' }, { decision: 'reject', message: 'not that' }]);
    await expect(refused.session.answer('nope', { allow: true })).rejects.toThrow('No open question');
  });

  it('answers a question with its text, and cancels it when refused', async () => {
    const { session, signals } = await open();
    const running = session.send('question');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    expect(signals).toContainEqual({ type: 'ask', ask: { id: 'frm_1', kind: 'question', title: 'Pick a name', detail: 'Name', questions: [{ question: 'Name', options: [] }] } });
    await session.answer('frm_1', { allow: true, text: 'Ana' });
    await expect(running).resolves.toEqual({ end: 'done', text: 'got' });
    const reply = (await logged()).find((entry) => String(entry.path).includes('/form/frm_1/reply'));
    expect(reply?.body).toEqual({ answer: { name: 'Ana' } });

    const cancelled = await open();
    const second = cancelled.session.send('question');
    await vi.waitFor(() => expect(cancelled.signals.some((signal) => signal.type === 'ask')).toBe(true));
    await cancelled.session.answer('frm_1', { allow: false });
    await expect(second).resolves.toMatchObject({ end: 'done' });
    expect((await logged()).some((entry) => entry.method === 'DELETE' && String(entry.path).includes('/form/frm_1'))).toBe(true);
  });

  it('ends a turn as failed when the program stops in the middle of it', async () => {
    const { session } = await open();
    const turn = await session.send('crash');
    expect(turn.end).toBe('failed');
    expect(turn.text).toMatch(/^OpenCode stopped/);
  });

  it('names the cause from the structured status, not from the words of the error', async () => {
    const { session } = await open();
    expect(await session.send('err429')).toEqual({ end: 'failed', text: 'Too many', cause: 'allowance_used' });
    expect(await session.send('err503')).toEqual({ end: 'failed', text: 'Down', cause: 'outage' });
    expect(await session.send('auth')).toEqual({ end: 'failed', text: 'Sign in', cause: 'signed_out' });
  });

  it('ignores events and lines of an unknown shape', async () => {
    const { session } = await open();
    await expect(session.send('junk')).resolves.toEqual({ end: 'done', text: 'ok' });
  });

  it('starts each session with exactly the rules for full, guarded and read only, and the plan agent when read only', async () => {
    const cwd = dir;
    expect(permissionRules('full', false, cwd)).toEqual([{ action: '*', resource: '*', effect: 'allow' }]);
    expect(permissionRules('guarded', false, cwd)).toContainEqual({ action: 'edit', resource: '*', effect: 'allow' });
    expect(permissionRules('guarded', false, cwd)).toContainEqual({ action: 'external_directory', resource: '*', effect: 'ask' });
    expect(permissionRules('guarded', true, cwd)).toEqual([
      { action: 'edit', resource: '*', effect: 'deny' },
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'webfetch', resource: '*', effect: 'deny' },
    ]);
    await open({ access: 'full' });
    await open({ access: 'guarded' });
    await open({ access: 'guarded', readOnly: true });
    const creates = (await logged()).filter((entry) => entry.method === 'POST' && entry.path === '/api/session').map((entry) => entry.body as Record<string, unknown>);
    expect(creates[0]).toMatchObject({ permissions: [{ action: '*', resource: '*', effect: 'allow' }] });
    expect(creates[0]).not.toHaveProperty('agent');
    expect(creates[1]?.permissions).toEqual(permissionRules('guarded', false, dir));
    expect(creates[2]).toMatchObject({ agent: 'plan', permissions: permissionRules('guarded', true, dir) });
    expect(creates[2]?.permissions).toEqual(expect.arrayContaining([{ action: 'edit', resource: '*', effect: 'deny' }]));
  });

  it('starts the program with no key from the environment, and with its own server password', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-real');
    await open();
    const start = (await logged()).find((entry) => Array.isArray(entry.keys));
    expect(start?.keys).not.toContain('OPENAI_API_KEY');
    const argv = start?.argv as string[];
    expect(argv).toEqual(expect.arrayContaining(['serve', '--hostname', '127.0.0.1', '--port']));
  });

  it('closes the server and everything it started, and leaves no port open; a second close does nothing', async () => {
    const { session } = await open();
    const log = await logged();
    const started = log.find((entry) => typeof entry.grandchild === 'number');
    const argv = log.find((entry) => Array.isArray(entry.argv))?.argv as string[];
    const port = Number(argv[argv.indexOf('--port') + 1]);
    await session.close();
    await session.close();
    await vi.waitFor(() => expect(alive(started?.grandchild as number)).toBe(false), { timeout: 5_000 });
    await expect(fetch(`http://127.0.0.1:${port}/api/info`)).rejects.toThrow();
  });

  it('reports signed out from its account list, and signed in when one account is listed', async () => {
    const status = await agent().status();
    expect(status).toMatchObject({ installed: true, version: '2.5.1', signedIn: false, signInCommand: 'opencode auth login' });
    expect(status.problem).toMatch(/No OpenCode account/);
    const argv = (await logged()).find((entry) => Array.isArray(entry.argv) && entry.argv.includes('auth'))?.argv as string[];
    expect(argv).toContain('--standalone');
    vi.stubEnv('FAKE_ACCOUNTS', '[{"provider":"example"}]');
    expect((await agent().status()).signedIn).toBe(true);
  });

  it('lists the models of the server, and reads the limits the program reports, else gives null', async () => {
    expect(await agent().models()).toEqual([{ id: 'fake/m1', name: 'Model One' }]);
    vi.stubEnv('FAKE_LIMITS', JSON.stringify({
      workspace: { id: 'w', name: 'n', usageURL: 'u' },
      go: { rolling: { percent: 12, limited: false, resetsAt: 1000 }, weekly: { percent: 40, limited: false, resetsAt: 2000 }, monthly: { percent: 5, limited: false, resetsAt: 3000 } },
      budgets: [{ id: 'b', limit: 20, spent: 5.5 }],
    }));
    const allowance = await agent().allowance();
    expect(allowance?.windows.map((window) => [window.name, window.usedPercent])).toEqual([['Rolling', 12], ['Weekly', 40], ['Monthly', 5]]);
    expect(allowance?.credit).toBe('$14.50');
    const reads = (await logged()).filter((entry) => String(entry.path).startsWith('/api/experimental/usage/limits'));
    expect(String(reads[0]?.path)).toContain('location%5Bdirectory%5D=');
    vi.stubEnv('FAKE_LIMITS', '');
    expect(await agent().allowance()).toBeNull();
  });
});
