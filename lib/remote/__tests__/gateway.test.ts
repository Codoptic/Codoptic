// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/alerts/channels', () => ({ notifyMac: vi.fn(async () => undefined) }));

import { APPROVAL_COOKIE, getApprovalNonce } from '@/lib/security/approvalAuthority';
import { getApiToken } from '@/lib/security/apiToken';
import { endSessionsOf, openPairing, PAIRING_MS, pairingUntil, readSession, removePhone, resetAccess, SESSION_IDLE_MS, SESSION_MAX_MS } from '../access';
import { CONFIRMED_HEADER, GATE_HEADER, gateValue, PHONE_HEADER, phoneCaller } from '../gate';
import { createGateway } from '../gateway';
import { readRemote } from '../store';
import { SoftPasskey } from './softPasskey';

const HOST = 'codoptic.example.workers.dev';
const ORIGIN = `https://${HOST}`;
let seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let app: http.Server;
let gateway: http.Server;
let base: string;

const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

/** fetch would drop Host, Origin and Cookie, which are what is tested here. */
function call(pathname: string, options: { method?: string; headers?: Record<string, string>; body?: unknown; raw?: string; cookie?: string; ip?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: Record<string, never> }> {
  const method = options.method ?? (options.body !== undefined || options.raw !== undefined ? 'POST' : 'GET');
  return new Promise((resolve, reject) => {
    // A connection of its own: a shared one the gateway cut for too large a body failed the next test.
    const request = http.request(`${base}/`, { agent: false, method, path: pathname, headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': options.ip ?? '203.0.113.7', ...(method === 'POST' ? { origin: ORIGIN, 'content-type': 'application/json' } : {}), ...(options.cookie ? { cookie: options.cookie } : {}), ...options.headers } }, (response) => {
      let text = '';
      response.on('data', (part) => (text += part)).on('end', () => {
        let json = {} as Record<string, never>;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: response.statusCode!, headers: response.headers, text, json });
      });
    });
    request.on('error', reject);
    request.end(options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)));
  });
}
const cookieFrom = (headers: http.IncomingHttpHeaders) => headers['set-cookie']![0]!.split(';')[0]!;
const tokenOf = (cookie: string) => cookie.split('=')[1]!;

async function pair(passkey = new SoftPasskey(ORIGIN, HOST), code = openPairing().code) {
  const asked = await call('/auth/pair/options', { body: { code } });
  const { challengeId, options } = asked.json as unknown as { challengeId: string; options: { challenge: string } };
  const answer = await call('/auth/pair/verify', { body: { code, challengeId, name: 'Test phone', response: passkey.register(options.challenge) } });
  return { passkey, code, answer, cookie: answer.status === 200 ? cookieFrom(answer.headers) : '' };
}
async function challenge(address: string, body: unknown, cookie?: string) {
  return (await call(address, { body, cookie })).json as unknown as { challengeId: string; options: { challenge: string } };
}

beforeAll(async () => {
  process.env.CODOPTIC_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'codoptic-remote-'));
  app = http.createServer((req, res) => {
    let body = '';
    req.on('data', (part) => (body += part)).on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url!.startsWith('/api/phone/stream')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: ping\ndata: 1\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': req.url!.startsWith('/phone') ? 'text/html' : 'application/json', 'set-cookie': [`codoptic_session=${getApiToken()}`, `${APPROVAL_COOKIE}=${getApprovalNonce()}`], 'x-internal': 'yes' });
      res.end(req.url!.startsWith('/phone') ? '<html><script>one()</script><script src="/x.js"></script></html>' : '{"ok":true}');
    });
  });
  const appBase = await listen(app);
  gateway = createGateway({ site: () => ({ origin: ORIGIN, host: HOST }), app: () => appBase });
  base = await listen(gateway);
});
afterAll(() => {
  app.closeAllConnections();
  gateway.closeAllConnections();
  app.close();
  gateway.close();
  delete process.env.CODOPTIC_STATE_DIR;
});
beforeEach(async () => {
  resetAccess();
  for (const phone of (await readRemote()).phones) await removePhone(phone.id);
  seen = [];
});

describe('without a session', () => {
  it('shows only the lock, and reaches nothing behind it', async () => {
    for (const address of ['/', '/phone', '/phone?run=run%3A1', '/pair']) {
      const answer = await call(address);
      expect(answer.status).toBe(200);
      expect(answer.text).toContain('id="go"');
      expect(answer.headers['set-cookie']).toBeUndefined();
      expect(answer.headers['content-security-policy']).toContain("script-src 'self';");
    }
    for (const address of ['/code', '/api/phone/home', '/api/phone/stream', '/api/code-space/agent', '/_next/static/chunks/main.js', '/settings', '/api/remote', '/api/phone/code-space/pictures/run-abc123/pic-abc123']) expect((await call(address)).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('refuses another host, another origin, a form post and other methods', async () => {
    expect((await call('/', { headers: { 'x-forwarded-host': 'evil.example' } })).status).toBe(421);
    expect((await call('/auth/options', { body: {}, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('/auth/options', { body: {}, headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await call('/auth/options', { method: 'DELETE' })).status).toBe(405);
    expect((await call('/auth/options', { raw: 'x'.repeat(70_000) })).status).toBe(413);
  });

  it('slows down one address, without keeping everyone else out', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await call('/auth/pair/options', { body: { code: 'guess' } })).status;
    expect(last).toBe(429);
    expect((await call('/auth/options', { body: {}, ip: '198.51.100.1' })).status).toBe(200);
    for (let i = 0; i < 200; i++) last = (await call('/auth/options', { body: {}, ip: `198.51.100.${i % 50}` })).status;
    expect(last).toBe(200);
  });
});

describe('pairing', () => {
  it('works once, and gives a strict session cookie', async () => {
    const { answer, code } = await pair();
    expect(answer.status).toBe(200);
    expect(answer.headers['set-cookie']![0]).toMatch(/^__Host-codoptic_phone=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200$/);
    expect(pairingUntil()).toBeNull();
    expect((await call('/auth/pair/options', { body: { code } })).status).toBe(403);
    expect((await readRemote()).phones.map((phone) => phone.name)).toEqual(['Test phone']);
  });

  it('gives one link to one phone when two race for it', async () => {
    const { code } = openPairing();
    const [first, second] = await Promise.all([pair(new SoftPasskey(ORIGIN, HOST), code), pair(new SoftPasskey(ORIGIN, HOST), code)]);
    expect([first.answer.status, second.answer.status].sort()).toEqual([200, 403]);
    expect((await readRemote()).phones).toHaveLength(1);
  });

  it('expires, and a new link ends the one before', async () => {
    const old = openPairing().code;
    openPairing();
    expect((await call('/auth/pair/options', { body: { code: old } })).status).toBe(403);
    expect(pairingUntil(Date.now() + PAIRING_MS + 1)).toBeNull();
  });

  it('refuses a passkey made for another site', async () => {
    const { answer } = await pair(new SoftPasskey('https://evil.example', HOST));
    expect(answer.status).toBe(400);
    expect((await pair(new SoftPasskey(ORIGIN, 'evil.example'))).answer.status).toBe(400);
  });
});

describe('signing in', () => {
  it('needs the paired passkey, checked by the person, for this site, once', async () => {
    const { passkey } = await pair();
    const verify = async (make: (value: string) => unknown) => {
      const { challengeId, options } = await challenge('/auth/options', {});
      return { status: (await call('/auth/verify', { body: { challengeId, response: make(options.challenge) } })).status, challengeId, value: options.challenge };
    };
    expect((await verify((value) => passkey.signIn(value, { verified: false }))).status).toBe(403);
    expect((await verify((value) => passkey.signIn(value, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await verify((value) => new SoftPasskey(ORIGIN, HOST).signIn(value))).status).toBe(403);
    expect((await verify(() => passkey.signIn('bm90LWl0')))!.status).toBe(403);
    const good = await verify((value) => passkey.signIn(value));
    expect(good.status).toBe(200);
    expect((await call('/auth/verify', { body: { challengeId: good.challengeId, response: passkey.signIn(good.value) } })).status).toBe(400);
  });

  it('names no phone to a stranger', async () => {
    await pair();
    expect(JSON.stringify((await challenge('/auth/options', {})).options)).toContain('"allowCredentials":[]');
  });

  it('ends when idle, at its limit, when locked, and when the phone is removed', async () => {
    const { cookie } = await pair();
    const token = tokenOf(cookie);
    expect(readSession(token, false, Date.now() + SESSION_IDLE_MS + 1_000)).toBeNull();
    const second = await pair();
    for (let at = 0; at < SESSION_MAX_MS; at += SESSION_IDLE_MS / 2) expect(readSession(tokenOf(second.cookie), true, Date.now() + at)).not.toBeNull();
    expect(readSession(tokenOf(second.cookie), true, Date.now() + SESSION_MAX_MS + 1_000)).toBeNull();
    const third = await pair();
    expect((await call('/auth/lock', { body: {}, cookie: third.cookie })).status).toBe(200);
    expect((await call('/api/phone/home', { cookie: third.cookie })).status).toBe(401);
    const fourth = await pair();
    await removePhone((await readRemote()).phones.at(-1)!.id);
    expect((await call('/api/phone/home', { cookie: fourth.cookie })).status).toBe(401);
  });
});

describe('with a session', () => {
  it('reaches the phone page and its routes, and nothing else', async () => {
    const { cookie } = await pair();
    for (const address of ['/phone', '/phone?run=a', '/_next/static/chunks/a-b_c.js', '/api/phone/home', '/api/phone/projects', '/api/phone/schedules', '/api/phone/diagrams?id=a&page=1', '/api/phone/runs/run%3A1/changes', '/api/phone/runs/run%3A1/screen', '/api/phone/recap?since=5', '/api/phone/attachment?id=a%2Fb.png', '/api/phone/runs/run%3A1/file?path=docs%2Freport.pdf', '/api/phone/runs/run%3A1/shot?id=artifact-run-1', '/api/phone/runs/run%3A1/tasks', '/api/phone/branches?project=a', '/api/phone/folders?path=Work', '/api/phone/commands?project=a', '/api/phone/research', '/api/phone/research/abc123def456', '/api/phone/runs/run%3A1/journal', '/api/phone/analytics/usage?days=30', '/api/phone/analytics/budgets', '/api/phone/analytics/sources?days=30', '/api/phone/tic/files?path=images%2Ffox-1.png', '/api/phone/reviews', '/api/phone/reviews/rev1', '/api/phone/hooks?projectId=a', '/api/phone/helpers?projectId=a', '/api/phone/sandbox', '/api/phone/review-eval?projectId=a']) expect([address, (await call(address, { cookie })).status]).toEqual([address, 200]);
    for (const address of [
      '/code', '/settings', '/api/remote', '/api/remote/diagrams', '/api/code-space/agent', '/api/code-space/terminal', '/api/browsers', '/api/alerts/settings', '/api/phone', '/api/phone/homes', '/api/phone/runs/a/b',
      '/api/phone/runs/a/file/extra', '/api/phone/runs/a/files', '/api/phone/attachment/a', '/api/code-space/attachment?id=a',
      '/api/phone/../remote', '/api/phone/%2e%2e/remote', '/_next/static/../../api/remote', '/_next/static/%2e%2e/%2e%2e/api/remote', '/_next/static/..%2f..%2fapi/remote', '//evil.example/api/phone/home', '/phone/..%2fcode', '/_next/image?url=x',
    ]) expect([address, (await call(address, { cookie })).status]).toEqual([address, 404]);
    for (const address of ['/api/phone/home', '/api/phone/recap', '/api/remote', '/api/code-space/tool-calls/a/approve', '/phone', '/api/phone/analytics/sources', '/api/phone/tic/files/open']) expect([address, (await call(address, { body: {}, cookie })).status]).toEqual([address, 404]);
    expect(seen.every((item) => /^\/(phone(\?|$)|_next\/static\/chunks|api\/phone\/)/.test(item.url))).toBe(true);
  });

  it('reads other agents\' usage on the phone with a GET only, and never changes a source from there', async () => {
    const { cookie } = await pair();
    const read = await call('/api/phone/analytics/sources?days=30', { cookie });
    expect(read.status).toBe(200);
    expect(seen.at(-1)?.method).toBe('GET');
    expect(seen.at(-1)?.url).toBe('/api/phone/analytics/sources?days=30');
    expect((await call('/api/phone/analytics/sources', { body: { action: 'enable', source: 'claude-code' }, cookie })).status).toBe(404);
    expect((await call('/api/phone/analytics/sources', { body: { action: 'enable', source: 'claude-code' } })).status).toBe(401);
    expect((await call('/api/phone/analytics/sources?days=30')).status).toBe(401);
  });

  it('reads branches and tasks only from a paired phone, and nothing else is opened by them', async () => {
    const { cookie } = await pair();
    for (const address of ['/api/phone/branches?project=a', '/api/phone/runs/run%3A1/tasks']) {
      expect([address, (await call(address, { cookie })).status]).toEqual([address, 200]);
      expect([address, (await call(address)).status]).toEqual([address, 401]);
    }
    expect((await call('/api/phone/branches', { method: 'POST', body: {}, cookie })).status).toBe(404);
    expect((await call('/api/phone/runs/run%3A1/tasks/extra', { cookie })).status).toBe(404);
    for (const address of ['/api/phone/reviews', '/api/phone/reviews/rev1', '/api/phone/runs/run%3A1/side', '/api/phone/runs/run%3A1/dirs', '/api/phone/helpers']) {
      expect([address, (await call(address, { body: {}, cookie })).status]).toEqual([address, 200]);
    }
    expect((await call('/api/code-space/sessions/s/dirs', { body: { path: '/tmp' }, cookie })).status).toBe(404);
  });

  it('counts a visible page as in use with its heartbeat, and only from a paired phone', async () => {
    const { cookie } = await pair();
    expect((await call('/api/phone/seen', { body: {}, cookie })).status).toBe(200);
    expect((await call('/api/phone/seen', { body: {} })).status).toBe(401);
    expect((await call('/api/phone/seen', { method: 'GET', cookie })).status).toBe(404);
  });

  it('takes pictures and recordings where they belong, and only there', async () => {
    const { cookie } = await pair();
    const raw = JSON.stringify({ data: 'x'.repeat(3_000_000) });
    for (const address of ['/api/phone/act', '/api/phone/start', '/api/phone/transcribe', '/api/phone/tic/attachment']) expect([address, (await call(address, { raw, cookie })).status]).toEqual([address, 200]);
    const small = 'x'.repeat(264144);
    expect((await call('/api/phone/push', { raw: small, cookie })).status).toBe(413);
    expect((await call('/api/phone/transcribe', { raw: small })).status).toBe(401);
  });

  it('takes a message with files, up to 90 MB, on act and start only, and refuses more', async () => {
    const { cookie } = await pair();
    const big = JSON.stringify({ data: 'x'.repeat(16 * 1024 * 1024) });
    for (const address of ['/api/phone/act', '/api/phone/start']) expect([address, (await call(address, { raw: big, cookie })).status]).toEqual([address, 200]);
    // The gateway answers 413 and drops the connection while the body is still arriving, so the sender may see either.
    const refused = (address: string, raw: string) => call(address, { raw, cookie }).then((answer) => answer.status, () => 'cut off');
    expect([413, 'cut off']).toContain(await refused('/api/phone/transcribe', big));
    expect([413, 'cut off']).toContain(await refused('/api/phone/act', JSON.stringify({ data: 'x'.repeat(91 * 1024 * 1024) })));
  });

  it('never lets Codoptic’s own cookies or headers out, nor the phone’s forged ones in', async () => {
    const { cookie } = await pair();
    const page = await call('/phone', { cookie: `${cookie}; ${APPROVAL_COOKIE}=forged`, headers: { [GATE_HEADER]: 'forged', [PHONE_HEADER]: 'someone', [CONFIRMED_HEADER]: 'all', authorization: 'Bearer x', 'x-codoptic-token': 'x' } });
    expect(page.headers['set-cookie']).toBeUndefined();
    expect(page.headers['x-internal']).toBeUndefined();
    expect(JSON.stringify(page.headers) + page.text).not.toContain(getApprovalNonce());
    expect(page.headers['content-security-policy']).toMatch(/script-src 'self' 'sha256-[\w+/=]+';/);
    const got = seen.at(-1)!.headers;
    expect(got[GATE_HEADER]).toBe(gateValue());
    expect(got[PHONE_HEADER]).not.toBe('someone');
    expect([got[CONFIRMED_HEADER], got.authorization, got['x-codoptic-token'], got['x-forwarded-host']]).toEqual([undefined, undefined, undefined, undefined]);
    expect(got.cookie).not.toContain('codoptic_phone');
    expect(got.cookie).not.toContain('forged');
  });

  it('passes a passkey confirmation on for that one request, once', async () => {
    const { cookie, passkey } = await pair();
    const confirm = async (request: string, answerFor = request) => {
      const { challengeId, options } = await challenge('/auth/confirm/options', { request }, cookie);
      return (await call('/auth/confirm/verify', { body: { request: answerFor, challengeId, response: passkey.signIn(options.challenge) }, cookie })).status;
    };
    const act = async (toolCallId: string) => {
      await call('/api/phone/act', { body: { do: 'approve', toolCallId }, cookie });
      return seen.at(-1)!.headers[CONFIRMED_HEADER];
    };
    expect(await act('call:1')).toBeUndefined();
    expect(await confirm('call:1', 'call:2')).toBe(400);
    expect(await confirm('call:1')).toBe(200);
    expect(await act('call:2')).toBeUndefined();
    expect(await act('call:1')).toBe('call%3A1');
    expect(await act('call:1')).toBeUndefined();
    // Another paired phone's passkey does not confirm in this session.
    const other = await pair();
    const { challengeId, options } = await challenge('/auth/confirm/options', { request: 'call:3' }, cookie);
    expect((await call('/auth/confirm/verify', { body: { request: 'call:3', challengeId, response: other.passkey.signIn(options.challenge) }, cookie })).status).toBe(403);
    // A sign-in answer cannot be used as a confirmation either.
    const plain = await challenge('/auth/options', {});
    expect((await call('/auth/confirm/verify', { body: { request: 'call:3', challengeId: plain.challengeId, response: passkey.signIn(plain.options.challenge) }, cookie })).status).toBe(400);
  });

  it('cuts a live stream when the phone is locked out', async () => {
    const { cookie } = await pair();
    const ended = new Promise<string>((resolve, reject) => {
      http.get(`${base}/api/phone/stream`, { headers: { 'x-forwarded-host': HOST, cookie } }, (response) => {
        response.once('data', () => endSessionsOf());
        response.on('close', () => resolve('closed')).on('error', () => resolve('closed'));
      }).on('error', reject);
    });
    expect(await ended).toBe('closed');
  }, 15_000);
});

describe('the phone routes', () => {
  it('answer only the gateway', () => {
    const ask = (headers: Record<string, string>) => phoneCaller(new Request('http://localhost/api/phone/home', { headers }));
    expect(ask({})).toBeNull();
    expect(ask({ [GATE_HEADER]: 'x', [PHONE_HEADER]: 'a' })).toBeNull();
    expect(ask({ [GATE_HEADER]: gateValue() })).toBeNull();
    expect(ask({ [GATE_HEADER]: gateValue(), [PHONE_HEADER]: 'a' })).toEqual({ phoneId: 'a', confirmed: null });
  });
});
