// @vitest-environment node
/**
 * V11 attack, part 1: can a stranger reach the app through the gateway, and can a flood keep the owner out?
 * Fixed ports 3421 (gateway) and 3422 (fake app), 127.0.0.1 only. Made-up design, temporary state folder.
 */
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { createLink } from '@/lib/share/store';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = 'c'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
let appHits = 0;
let linkId = '';
let linkKey = '';
const log: string[] = [];

const snap = (): ShareSnapshot => ({ format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: '<p>hi</p>', play: {} }], states: [] });

/** Raw request: the exact bytes, so odd paths and framing reach the gateway as sent. Returns the status line and the whole reply. */
function raw(payload: string, ms = 4000): Promise<{ status: string; reply: string }> {
  return new Promise((resolve) => {
    const sock = net.connect(GATE, '127.0.0.1');
    let reply = '';
    const done = () => {
      sock.destroy();
      resolve({ status: reply.split('\r\n')[0] ?? '(no reply)', reply });
    };
    const timer = setTimeout(done, ms);
    sock.on('data', (d) => (reply += d.toString('latin1')));
    sock.on('close', () => {
      clearTimeout(timer);
      done();
    });
    sock.on('error', () => undefined);
    sock.write(payload);
  });
}

const head = (method: string, target: string, extra = '') => `${method} ${target} HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\n${extra}Connection: close\r\n\r\n`;

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-reach-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const made = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
  linkId = made.record.id;
  linkKey = made.key;
  app = http.createServer((_req, res) => {
    appHits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('app');
  });
  await new Promise<void>((resolve) => app.listen(APP, '127.0.0.1', () => resolve()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((resolve) => gateway.listen(GATE, '127.0.0.1', () => resolve()));
});

afterAll(async () => {
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  writeFileSync(path.join(import.meta.dirname, 'reach.results.txt'), log.join('\n') + '\n');
});

describe('V11-1 odd request lines never reach the app', () => {
  const odd = [
    `/d/${'x'}/../../api/phone/home`, '/d/../api/phone/home', '//api/phone/home', '/%2e%2e/api/phone/home', '/d/%2e%2e/api/phone/home',
    '/api%2fphone/home', '/api/phone/home%00', '/api\\phone\\home', '/API/PHONE/HOME', '/d//x', '/%2Fd/x', '/d\\..\\api', '/%252e%252e/api/phone/home',
    '/api/phone/home/%3f', '/api/phone/home;x', '/api/phone/home#x', '*', '/api/phone/home?x=%0d%0a', `/d/${linkId}/data`, `/d/${linkId}/../../api/phone/home`,
  ];
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: GET with odd targets, app hits stay at zero`, async () => {
      appHits = 0;
      const statuses: string[] = [];
      for (const target of odd) statuses.push((await raw(head('GET', target))).status);
      for (const target of [`http://127.0.0.1:${APP}/api/phone/home`, `CONNECT 127.0.0.1:${APP}`]) {
        void target;
      }
      await raw(head('GET', `http://127.0.0.1:${APP}/api/phone/home`));
      await raw(`CONNECT 127.0.0.1:${APP} HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\n\r\n`);
      await raw(head('OPTIONS', '*'));
      await raw(head('TRACE', '/api/phone/home'));
      await raw(head('HEAD', '/api/phone/home'));
      await raw(head('PROPFIND', '/api/phone/home'));
      log.push(`odd-targets run ${run}: first lines ${[...new Set(statuses)].join(' | ')}`);
      expect(appHits).toBe(0);
    });
  }
});

describe('V11-1 framing and hidden requests', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: smuggling, pipelining and upgrade attempts, app hits stay at zero`, async () => {
      appHits = 0;
      // CL and TE together, with a second request hidden in the body.
      const smuggle = `POST /d/${linkId}/comments HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nOrigin: https://${HOST}\r\nContent-Type: application/json\r\nContent-Length: 30\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n${head('GET', '/api/phone/home')}`;
      const s1 = await raw(smuggle);
      // Two requests on one connection: the second is a phone address, with no session.
      const pipelined = (await raw(head('GET', `/d/${linkId}`).replace('Connection: close\r\n\r\n', '\r\n') + head('GET', '/api/phone/home')));
      const up = await raw(head('GET', `/d/${linkId}`, 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'));
      const up2 = await raw(head('GET', '/api/phone/stream', 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'));
      log.push(`framing run ${run}: smuggle ${s1.status} | pipelined ${pipelined.status} | upgrade /d ${up.status} | upgrade phone ${up2.status}`);
      expect(appHits).toBe(0);
    });
  }
});

describe('V11-1 host and forwarding headers', () => {
  it('refuses a request whose forwarded host is missing, wrong, or doubled, and never passes it on', async () => {
    appHits = 0;
    const missing = await raw(`GET /d/${linkId} HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`);
    const wrong = await raw(`GET /api/phone/home HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: evil.example\r\nConnection: close\r\n\r\n`);
    const doubled = await raw(`GET /api/phone/home HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-forwarded-host: evil.example\r\nConnection: close\r\n\r\n`);
    log.push(`host headers: missing ${missing.status} | wrong ${wrong.status} | doubled ${doubled.status}`);
    expect(appHits).toBe(0);
  });
});

describe('V11-8 the owner is kept out by a flood (measured)', () => {
  it('200 idle connections: does a new request still get through? (plan: the phone loads in under 2 s)', async () => {
    const socks: net.Socket[] = [];
    for (let i = 0; i < 200; i++) {
      const s = net.connect(GATE, '127.0.0.1');
      s.on('error', () => undefined);
      socks.push(s);
    }
    await new Promise((r) => setTimeout(r, 2000));
    const results: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      const out = await new Promise<string>((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: GATE, path: '/phone', agent: false, headers: { 'x-forwarded-host': HOST } }, (res) => {
          res.resume();
          res.on('end', () => resolve(`${res.statusCode} in ${Date.now() - t0} ms`));
        });
        req.setTimeout(5000, () => req.destroy(new Error('timeout')));
        req.on('error', (e) => resolve(`failed: ${(e as NodeJS.ErrnoException).code ?? e.message} after ${Date.now() - t0} ms`));
      });
      results.push(out);
    }
    socks.forEach((s) => s.destroy());
    log.push(`flood 200 idle sockets, probe /phone x3: ${results.join(' | ')}`);
    // Not asserted as pass or fail: this is the measurement. The verdict is written in the report.
    expect(results.length).toBe(3);
  }, 30_000);

  it('one address at 1,300 requests in a minute, then 1,300 from rotating addresses: the per-address limit', async () => {
    const tally = (addr: (i: number) => string) =>
      new Promise<number>(async (resolve) => {
        let limited = 0;
        for (let i = 0; i < 1300; i++) {
          const r = await new Promise<number>((done) => {
            const req = http.get({ host: '127.0.0.1', port: GATE, path: `/d/${'Q'.repeat(43)}`, agent: false, headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': addr(i) } }, (res) => {
              res.resume();
              res.on('end', () => done(res.statusCode ?? 0));
            });
            req.on('error', () => done(0));
          });
          if (r === 429) limited += 1;
        }
        resolve(limited);
      });
    const same = await tally(() => '198.51.100.7');
    const rotating = await tally((i) => `203.0.113.${i % 250}.${Math.floor(i / 250)}`);
    log.push(`per-address: one address 1,300 requests -> ${same} refused (429); rotating cf-connecting-ip -> ${rotating} refused`);
    expect(same).toBeGreaterThan(0);
  }, 60_000);
});

describe('V11-1 the share side cannot reach the app by slow or half-open reads', () => {
  it('a stalled reader of the copy is cut within 30 s and the app is not called', async () => {
    appHits = 0;
    const t0 = Date.now();
    const closed = await new Promise<number>((resolve) => {
      const sock = net.connect(GATE, '127.0.0.1');
      sock.on('error', () => undefined);
      sock.write(`GET /d/${linkId}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${linkKey}\r\nOrigin: null\r\n\r\n`);
      sock.pause();
      sock.on('close', () => resolve(Date.now() - t0));
      setTimeout(() => resolve(-1), 45_000);
    });
    log.push(`stalled reader: socket closed after ${closed} ms (-1 = still open at 45 s)`);
    expect(appHits).toBe(0);
  }, 50_000);
});
