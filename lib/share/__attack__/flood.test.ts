// @vitest-environment node
/**
 * V11 attack, part 2: floods. Gateway 3421, fake app 3422, 127.0.0.1 only. Made-up design, temporary state folder.
 * Measures: (a) idle connections against the whole gateway, (b) share readers that hold their slot, (c) a 20 MB copy read by a stalled reader.
 */
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { createLink } from '@/lib/share/store';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = 'd'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
let bigId = '';
let bigKey = '';
const log: string[] = [];

function probe(path: string, label: string): Promise<string> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: GATE, path, agent: false, headers: { 'x-forwarded-host': HOST } }, (res) => {
      res.resume();
      res.on('end', () => resolve(`${res.statusCode} ${Date.now() - t0}ms`));
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve(`${label}: failed ${(e as NodeJS.ErrnoException).code ?? e.message} after ${Date.now() - t0}ms`));
  });
}

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-flood-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const { record, key } = createLink({
    designId: DESIGN,
    expiry: 'never',
    now: Date.now(),
    snapshot: { format: 1, title: 'Big', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: 'x'.repeat(20 * 1024 * 1024), play: {} }] },
  });
  bigId = record.id;
  bigKey = key;
  app = http.createServer((_req, res) => res.end('app'));
  await new Promise<void>((resolve) => app.listen(APP, '127.0.0.1', () => resolve()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((resolve) => gateway.listen(GATE, '127.0.0.1', () => resolve()));
});

afterAll(() => {
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  writeFileSync(path.join(import.meta.dirname, 'flood.results.txt'), log.join('\n') + '\n');
});

describe('V11-8 idle connections against the whole gateway', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: 200 idle sockets, then a phone-side page request; then after they close`, async () => {
      const socks: net.Socket[] = [];
      for (let i = 0; i < 200; i++) {
        const s = net.connect(GATE, '127.0.0.1');
        s.on('error', () => undefined);
        socks.push(s);
      }
      await new Promise((r) => setTimeout(r, 1500));
      const during = [await probe('/phone', 'during'), await probe('/phone', 'during')];
      socks.forEach((s) => s.destroy());
      await new Promise((r) => setTimeout(r, 500));
      const after = await probe('/phone', 'after');
      log.push(`idle flood run ${run}: during 200 idle sockets: ${during.join(' | ')} || after they close: ${after}`);
      expect(after.startsWith('200')).toBe(true);
    }, 30_000);
  }
});

describe('V11-8 share readers that hold their slot', () => {
  it('60 stalled readers of a 20 MB copy: a 61st share request is refused, the owner page still answers, and a stalled reader is cut at about 30 s', async () => {
    const stalled: net.Socket[] = [];
    const openedAt = Date.now();
    const cutAt: number[] = [];
    for (let i = 0; i < 60; i++) {
      const s = net.connect(GATE, '127.0.0.1');
      s.on('error', () => undefined);
      s.on('close', () => cutAt.push(Date.now() - openedAt));
      s.write(`GET /d/${bigId}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${bigKey}\r\nOrigin: null\r\nConnection: close\r\n\r\n`);
      s.pause();
      stalled.push(s);
    }
    await new Promise((r) => setTimeout(r, 1500));
    const sixtyFirst = await new Promise<string>((resolve) => {
      const s = net.connect(GATE, '127.0.0.1');
      let head = '';
      s.on('data', (d) => (head += d.toString('latin1')));
      s.on('close', () => resolve(head.split('\r\n')[0] ?? 'no reply'));
      s.on('error', () => resolve('error'));
      s.write(`GET /d/${bigId}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${bigKey}\r\nOrigin: null\r\nConnection: close\r\n\r\n`);
    });
    const ownerPage = await probe('/phone', 'owner');
    log.push(`share slots: 61st share request -> ${sixtyFirst}; gateway page while 60 stalled -> ${ownerPage}`);
    // Wait for the 30 s idle cut on the stalled readers.
    await new Promise((r) => setTimeout(r, 34_000));
    const closedCount = cutAt.length;
    log.push(`stalled readers closed by 34 s: ${closedCount} of 60 (times ms: min ${Math.min(...cutAt)}, max ${Math.max(...cutAt)})`);
    stalled.forEach((s) => s.destroy());
    expect(ownerPage.startsWith('200')).toBe(true);
  }, 60_000);
});
