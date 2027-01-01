// @vitest-environment node
/**
 * V11 attack, part 3: readers that take nothing from a copy. Gateway 3421, fake app 3422. Made-up 20 MB copy, temporary state folder.
 * Question: is a stalled reader cut (plan: a reader that stalls for 35 s ends), and can stalled readers hold every share slot?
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
const DESIGN = 'e'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
let bigId = '';
let bigKey = '';
const log: string[] = [];

const reqFor = (addr: string) => `GET /d/${bigId}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${bigKey}\r\nOrigin: null\r\ncf-connecting-ip: ${addr}\r\nConnection: close\r\n\r\n`;

/** A request with its own address, answered with a status line (or the refusal) and no reading beyond the first byte. */
function oneShot(addr: string): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect(GATE, '127.0.0.1');
    let head = '';
    s.on('data', (d) => {
      head += d.toString('latin1');
      if (head.includes('\r\n')) {
        resolve(head.split('\r\n')[0] ?? '');
        s.destroy();
      }
    });
    s.on('error', () => resolve('error'));
    s.on('close', () => resolve(head.split('\r\n')[0] || 'closed with no reply'));
    s.write(reqFor(addr));
  });
}

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-stall-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const made = createLink({
    designId: DESIGN,
    expiry: 'never',
    now: Date.now(),
    snapshot: { format: 1, title: 'Big', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: 'x'.repeat(20 * 1024 * 1024), play: {} }] },
  });
  bigId = made.record.id;
  bigKey = made.key;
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
  writeFileSync(path.join(import.meta.dirname, 'stall.results.txt'), log.join('\n') + '\n');
});

describe('V11-8 stalled copy readers', () => {
  it('one reader takes nothing for 35 s: is it cut, and how many bytes does it get when it resumes?', async () => {
    const s = net.connect(GATE, '127.0.0.1');
    let bytes = 0;
    let ended = false;
    s.on('error', () => undefined);
    s.on('close', () => (ended = true));
    s.on('data', (d) => (bytes += d.length));
    s.write(reqFor('198.51.100.20'));
    s.pause();
    await new Promise((r) => setTimeout(r, 35_000));
    const before = bytes;
    s.resume();
    await new Promise((r) => setTimeout(r, 4000));
    log.push(`single stall 35 s: bytes before resume ${before}; total after resume ${bytes} of about ${20 * 1024 * 1024}; closed ${ended}`);
    s.destroy();
    expect(bytes).toBeGreaterThan(0);
  }, 60_000);

  it('60 stalled readers from 60 addresses: a fresh reader is refused (503) at once, and again at 40 s', async () => {
    const stalled: net.Socket[] = [];
    for (let i = 0; i < 60; i++) {
      const s = net.connect(GATE, '127.0.0.1');
      s.on('error', () => undefined);
      s.write(reqFor(`198.51.100.${100 + i}`));
      s.pause();
      stalled.push(s);
    }
    await new Promise((r) => setTimeout(r, 1500));
    const early = await oneShot('203.0.113.99');
    await new Promise((r) => setTimeout(r, 38_000));
    const late = await oneShot('203.0.113.98');
    log.push(`60 stalled (60 addresses): fresh reader at 1.5 s -> ${early}; at 40 s -> ${late}`);
    stalled.forEach((s) => s.destroy());
    expect(early.length).toBeGreaterThan(0);
  }, 70_000);
});
