import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveShare } from '@/lib/share/serve';
import { createLink, endLink, readersOf } from '@/lib/share/store';

const DESIGN = 'd'.repeat(16);
const SIZE = 8 * 1024 * 1024;
let state: string;
let server: http.Server;
let port = 0;
let id = '';
let key = '';

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-stop-reading-'));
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

describe('F3 Stop ends a copy that is being read', () => {
  it('after Stop, a reader that already started gets no more of the copy', async () => {
    const received = await new Promise<number>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: `/d/${id}/data`, headers: { 'x-share-key': key } }, (res) => {
        expect(res.statusCode).toBe(200);
        let total = 0;
        let stopped = false;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (!stopped && total >= 1024 * 1024) {
            stopped = true;
            expect(readersOf(id)).toBe(1);
            endLink(id);
          }
        });
        res.on('end', () => resolve(total));
        res.on('close', () => resolve(total));
        res.on('error', () => resolve(total));
      });
      req.on('error', () => undefined);
      req.setTimeout(20_000, () => reject(new Error('timed out')));
    });
    // Before Stop, 1 MB arrived. After Stop, the reader is closed: it must not reach the full copy.
    expect(received).toBeLessThan(SIZE / 2);
    expect(readersOf(id)).toBe(0);
  }, 30_000);
});
