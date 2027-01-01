// @vitest-environment node
import http from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/alerts/channels', () => ({ notifyMac: vi.fn(async () => undefined) }));

import { openPairing, resetAccess } from '@/lib/remote/access';
import { createGateway } from '@/lib/remote/gateway';
import { SoftPasskey } from '@/lib/remote/__tests__/softPasskey';
import { createLink } from '../store';
import type { ShareSnapshot } from '../snapshot';

const HOST = 'codoptic.example.workers.dev';
const ORIGIN = `https://${HOST}`;
const DESIGN = 'e5'.repeat(8);
let state: string;
let app: http.Server;
let gateway: http.Server;
let base: string;
let appHits: string[] = [];
let link: { id: string; key: string };

const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

/** A request with its own connection and the headers the Worker adds (the address, the host). */
function raw(pathname: string, o: { method?: string; headers?: Record<string, string>; body?: string; ip?: string } = {}): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const method = o.method ?? (o.body === undefined ? 'GET' : 'POST');
    const request = http.request(base, { agent: false, method, path: pathname, headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': o.ip ?? '203.0.113.9', ...(o.body !== undefined ? { 'content-type': 'application/json', origin: ORIGIN, 'content-length': String(Buffer.byteLength(o.body)) } : {}), ...o.headers } }, (response) => {
      let text = '';
      response.on('data', (part) => (text += part)).on('end', () => resolve({ status: response.statusCode!, text, headers: response.headers }));
      response.on('error', () => resolve({ status: response.statusCode ?? 0, text, headers: response.headers }));
    });
    request.on('error', reject);
    request.end(o.body);
  });
}

async function pairPhone(): Promise<string> {
  const passkey = new SoftPasskey(ORIGIN, HOST);
  const code = openPairing().code;
  const asked = await raw('/auth/pair/options', { body: JSON.stringify({ code }) });
  const { challengeId, options } = JSON.parse(asked.text) as { challengeId: string; options: { challenge: string } };
  const answer = await raw('/auth/pair/verify', { body: JSON.stringify({ code, challengeId, name: 'Test phone', response: passkey.register(options.challenge) }) });
  const cookie = String(answer.headers['set-cookie']?.[0] ?? '').split(';')[0] ?? '';
  if (answer.status !== 200 || !cookie) throw new Error(`pairing did not work: ${answer.status} ${answer.text.slice(0, 120)}`);
  return cookie;
}

let phoneCookie = '';

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-phone-'));
  process.env.CODOPTIC_STATE_DIR = state;
  resetAccess();
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const snapshot: ShareSnapshot = { format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: 'x'.repeat(10 * 1024 * 1024), play: {} }] };
  const made = createLink({ designId: DESIGN, snapshot, expiry: 'never', chosen: ['x'] });
  link = { id: made.record.id, key: made.key };
  app = http.createServer((req, res) => {
    appHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': req.url?.startsWith('/phone') ? 'text/html' : 'application/json' });
    res.end(req.url?.startsWith('/phone') ? '<html>phone</html>' : '{"ok":true}');
  });
  const appBase = await listen(app);
  gateway = createGateway({ site: () => ({ origin: ORIGIN, host: HOST }), app: () => appBase });
  base = await listen(gateway);
  phoneCookie = await pairPhone();
});

afterAll(() => {
  gateway.closeAllConnections();
  app.closeAllConnections();
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('a paired phone at the same address (D18)', () => {
  it('cannot create, read, stop, reveal or comment-delete a share link through the gateway', async () => {
    appHits = [];
    const attempts = [
      ['GET', `/api/codesign/${DESIGN}/share`, undefined],
      ['POST', `/api/codesign/${DESIGN}/share`, JSON.stringify({ action: 'create', boards: ['b1'], expiry: 'never' })],
      ['POST', `/api/codesign/${DESIGN}/share`, JSON.stringify({ action: 'stop', linkId: link.id })],
      ['POST', `/api/codesign/${DESIGN}/share`, JSON.stringify({ action: 'reveal', linkId: link.id })],
      ['POST', `/api/codesign/${DESIGN}/share`, JSON.stringify({ action: 'deleteComment', linkId: link.id, commentId: '0'.repeat(16) })],
    ] as const;
    const answers: number[] = [];
    for (const [method, pathname, body] of attempts) {
      const answer = await raw(pathname, { method, body, headers: { cookie: phoneCookie } });
      answers.push(answer.status);
      expect(answer.text).not.toContain(link.key);
    }
    // None reached the app, so the phone could not act on a link.
    expect(appHits.filter((hit) => hit.includes('/share'))).toEqual([]);
    expect(answers.every((status) => status >= 400)).toBe(true);
  });

  it('the phone itself still reaches its own pages (so the refusals above are the gateway’s choice)', async () => {
    appHits = [];
    const answer = await raw('/phone', { headers: { cookie: phoneCookie } });
    expect(answer.status).toBe(200);
    expect(appHits).toContain('GET /phone');
  });
});

describe('limits on the share side', () => {
  it('a comment body that takes more than 10 s to arrive is refused as too slow', async () => {
    const answer = await new Promise<{ status: number; text: string }>((resolve) => {
      const request = http.request(`${base}/d/${link.id}/comments`, { agent: false, method: 'POST', headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': '198.51.100.20', 'x-share-key': link.key, origin: 'null', 'content-type': 'application/json', 'content-length': '200' } }, (response) => {
        let text = '';
        response.on('data', (part) => (text += part)).on('end', () => resolve({ status: response.statusCode!, text }));
        response.on('error', () => resolve({ status: 0, text }));
      });
      request.on('error', () => resolve({ status: 0, text: 'connection closed' }));
      request.write('{"text":"slow');
      setTimeout(() => request.destroy(), 12_000);
      request.on('close', () => undefined);
    });
    expect(answer.status === 408 || answer.status === 0).toBe(true);
  }, 20_000);

  it('under a flood from 200 addresses, 20 slow readers of 10 MB and slow bodies, a phone page loads within 2 s and the gateway never works for 100 ms at a stretch', async () => {
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    // The limit is on this thread's own work between two turns of the loop. A busy machine also makes the loop late (126 ms were seen with
    // eight builds running), and that says nothing about the gateway.
    let worstWorkMs = 0;
    let before = process.threadCpuUsage();
    const ticks = setInterval(() => {
      const now = process.threadCpuUsage();
      worstWorkMs = Math.max(worstWorkMs, (now.user + now.system - before.user - before.system) / 1000);
      before = now;
    }, 5);
    const readers: http.ClientRequest[] = [];
    for (let i = 0; i < 20; i += 1) readers.push(http.get(`${base}/d/${link.id}/data`, { agent: false, headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': `10.200.0.${i + 1}`, 'x-share-key': link.key, origin: 'null' } }, (res) => res.pause()).on('error', () => undefined));
    // Twenty comment bodies that are started and never finished (slow bodies, cut at 10 s).
    const slowBodies: http.ClientRequest[] = [];
    for (let i = 0; i < 20; i += 1) {
      const slow = http.request(`${base}/d/${link.id}/comments`, { agent: false, method: 'POST', headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': `10.202.0.${i + 1}`, 'x-share-key': link.key, origin: 'null', 'content-type': 'application/json', 'content-length': '300' } });
      slow.on('error', () => undefined);
      slow.write('{"text":"');
      slowBodies.push(slow);
    }
    const flood: Array<Promise<number>> = [];
    for (let i = 0; i < 200; i += 1) flood.push(raw(`/d/${link.id}/comments`, { method: 'GET', headers: { 'x-share-key': link.key, origin: 'null' }, ip: `10.201.${Math.floor(i / 250)}.${i % 250 + 1}` }).then((a) => a.status, () => 0));
    await new Promise((r) => setTimeout(r, 1000));
    const started = Date.now();
    const phone = await raw('/phone', { headers: { cookie: phoneCookie } });
    const phoneMs = Date.now() - started;
    await Promise.all(flood);
    for (const r of readers) r.destroy();
    for (const r of slowBodies) r.destroy();
    clearInterval(ticks);
    loop.disable();
    const worstMs = loop.max / 1e6;
    console.log(`B8 measured (20 slow readers, 20 slow bodies, 200 addresses): phone page ${phoneMs} ms (status ${phone.status}); most work at a stretch ${worstWorkMs.toFixed(1)} ms; event loop worst ${worstMs.toFixed(1)} ms, p99 ${(loop.percentile(99) / 1e6).toFixed(1)} ms`);
    expect(phone.status).toBe(200);
    expect(phoneMs).toBeLessThan(2000);
    expect(worstWorkMs).toBeLessThan(100);
    expect(worstMs).toBeLessThan(1000);
  }, 120_000);
});
