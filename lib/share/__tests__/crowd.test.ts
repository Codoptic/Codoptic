// @vitest-environment node
/**
 * Stalled readers cannot hold every share place. 60 readers from 60 addresses take a copy and read nothing; a fresh visitor
 * still gets the copy in under 2 s, because the reader that has taken least in the last 2 s is cut to make room.
 */
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLink } from '../store';
import { serveShare } from '../serve';
import type { ShareSnapshot } from '../snapshot';

const DESIGN = 'c3'.repeat(8);
let state: string;
let server: http.Server;
let base: string;
let link: { id: string; key: string };
const stalled: http.ClientRequest[] = [];

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-crowd-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const snapshot: ShareSnapshot = { format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: 'x'.repeat(20 * 1024 * 1024), play: {} }] };
  const made = createLink({ designId: DESIGN, snapshot, expiry: 'never', chosen: ['x'] });
  link = { id: made.record.id, key: made.key };
  server = http.createServer((req, res) => void serveShare(req, res, (req.url ?? '/').split('?')[0]!, req.method ?? 'GET').catch(() => res.destroy()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  for (const req of stalled) req.destroy();
  server.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

/** A reader that asks for the copy and then takes nothing. Resolves with the status once the headers arrive. */
function stall(index: number): Promise<number> {
  return new Promise((resolve) => {
    const req = http.get(`${base}/d/${link.id}/data`, { headers: { 'x-share-key': link.key, origin: 'null', 'cf-connecting-ip': `10.70.${Math.floor(index / 250)}.${index % 250}` } }, (res) => {
      res.pause();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    stalled.push(req);
  });
}

describe('stalled readers do not hold every share place', () => {
  it('60 stalled readers from 60 addresses, then a fresh visitor gets the copy in under 2 s', async () => {
    for (let i = 0; i < 60; i += 1) await stall(i);
    const started = Date.now();
    const res = await fetch(`${base}/d/${link.id}/data`, { headers: { 'x-share-key': link.key, origin: 'null', 'cf-connecting-ip': '10.71.0.1' } });
    const bytes = (await res.arrayBuffer()).byteLength;
    const took = Date.now() - started;
    expect(res.status).toBe(200);
    expect(bytes).toBeGreaterThan(20 * 1024 * 1024);
    expect(took).toBeLessThan(2000);
  }, 60_000);

  it('one address with many readers is not refused as a whole', async () => {
    const status = await new Promise<number>((resolve) => {
      const req = http.get(`${base}/d/${link.id}/data`, { headers: { 'x-share-key': link.key, origin: 'null', 'cf-connecting-ip': '10.72.0.9' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', () => resolve(0));
      stalled.push(req);
    });
    expect(status).toBe(200);
  }, 60_000);
});
