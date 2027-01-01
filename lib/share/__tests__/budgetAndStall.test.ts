import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveShare } from '@/lib/share/serve';
import { ByteBudget } from '@/lib/share/limits';
import { createLink } from '@/lib/share/store';

const DESIGN = 'f'.repeat(16);
const SIZE = 20 * 1024 * 1024;
let state: string;
let server: http.Server;
let port = 0;
let id = '';
let key = '';

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-budget-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const made = createLink({
    designId: DESIGN,
    expiry: 'never',
    snapshot: { format: 1, title: 'Made-up board', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: 'x'.repeat(SIZE), play: {} }] },
  });
  id = made.record.id;
  key = made.key;
  server = http.createServer((req, res) => void serveShare(req, res, new URL(req.url ?? '/', 'http://x').pathname, req.method ?? 'GET'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

/** A request that takes the status line and then closes: what a visitor does who leaves at once. */
function quickLeave(): Promise<number> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/d/${id}/data`, agent: false, headers: { 'x-share-key': key, 'cf-connecting-ip': `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } }, (res) => {
      const status = res.statusCode ?? 0;
      req.destroy();
      resolve(status);
    });
    req.on('error', () => resolve(0));
  });
}

describe('F6 the copy budget is charged by bytes sent, not at the start', () => {
  it('60 requests that leave at once, each from its own address, are none of them refused', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 60; i += 1) statuses.push(await quickLeave());
    expect(statuses.filter((status) => status === 429)).toHaveLength(0);
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
  }, 60_000);

  it('one address may use at most a quarter of the minute, other addresses keep the rest', () => {
    const budget = new ByteBudget(1024, 256);
    const now = 10_000_000;
    budget.charge('10.0.0.1', 256, now);
    expect(budget.left('10.0.0.1', now)).toBe(0);
    expect(budget.left('10.0.0.2', now)).toBe(256);
    budget.charge('10.0.0.2', 200, now);
    expect(budget.left('10.0.0.2', now)).toBe(56);
    // A minute later the bytes have left the window.
    expect(budget.left('10.0.0.1', now + 61_000)).toBe(256);
  });
});

describe('F5 a reader that takes nothing is cut at 10 s', () => {
  it('a paused reader of a 20 MB copy is closed on the Mac side within about 10 s', async () => {
    // A paused client stops reading its socket, so the visitor cannot see the close; the Mac's response closing is what counts.
    const closedAfter = await new Promise<number>((resolve) => {
      const t0 = Date.now();
      const watch = (req: http.IncomingMessage, res: http.ServerResponse) => {
        if (!req.url?.includes('/data')) return;
        res.once('close', () => resolve(Date.now() - t0));
      };
      server.on('request', watch);
      const req = http.get({ host: '127.0.0.1', port, path: `/d/${id}/data`, agent: false, headers: { 'x-share-key': key, 'cf-connecting-ip': '10.9.9.9' } }, (res) => {
        res.pause();
        res.on('error', () => undefined);
      });
      req.on('error', () => undefined);
      setTimeout(() => resolve(99_999), 20_000).unref();
      setTimeout(() => req.destroy(), 21_000).unref();
    });
    expect(closedAfter).toBeLessThan(12_000);
  }, 30_000);
});
