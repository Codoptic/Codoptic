// @vitest-environment node
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLink } from '../store';
import { serveShare } from '../serve';
import type { ShareSnapshot } from '../snapshot';

const DESIGN = 'a7'.repeat(8);
let state: string;
let server: http.Server;
let base: string;
let link: { id: string; key: string };

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-office-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  // A copy of about 10 MB, the size the brief gives for an ordinary design.
  const snapshot: ShareSnapshot = { format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: 'x'.repeat(10 * 1024 * 1024), play: {} }] };
  const made = createLink({ designId: DESIGN, snapshot, expiry: 'never', chosen: ['x'] });
  link = { id: made.record.id, key: made.key };
  server = http.createServer((req, res) => void serveShare(req, res, (req.url ?? '/').split('?')[0]!, req.method ?? 'GET').catch(() => res.destroy()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('an office at one address', () => {
  it('15 visitors who open a 10 MB design at the same moment, each with a comments request, all get their copy', async () => {
    const headers = { 'x-share-key': link.key, origin: 'null', 'cf-connecting-ip': '10.90.0.1' };
    const visitor = async () => {
      const [data, comments] = await Promise.all([
        fetch(`${base}/d/${link.id}/data`, { headers }).then(async (r) => ({ status: r.status, bytes: (await r.arrayBuffer()).byteLength })),
        fetch(`${base}/d/${link.id}/comments`, { headers }).then((r) => r.status),
      ]);
      return { dataStatus: data.status, bytes: data.bytes, commentsStatus: comments };
    };
    const answers = await Promise.all(Array.from({ length: 15 }, visitor));
    expect(answers.every((a) => a.dataStatus === 200 && a.commentsStatus === 200)).toBe(true);
    expect(answers[0]!.bytes).toBeGreaterThan(10 * 1024 * 1024);
  }, 60_000);
});
