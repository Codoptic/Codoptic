// @vitest-environment node
import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { descriptionsToReview } from '../descriptions';
import { createLink, setCommentsOff } from '../store';
import { serveShare } from '../serve';
import type { ShareSnapshot } from '../snapshot';

const snap = (html: string): ShareSnapshot => ({ format: 1, title: 't', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'B', kind: 'screen', w: 10, h: 10, html, play: {} }] });

describe('descriptions the board does not show', () => {
  it('lists an alt text with a word no board shows, and keeps one the board shows', () => {
    const list = descriptionsToReview(snap('<h1>Spring menu</h1><img alt="Spring menu"><img alt="secret payroll plan">'));
    expect(list).toEqual(['secret payroll plan']);
  });
  it('lists a title with a word no board shows, and keeps one the board shows', () => {
    const list = descriptionsToReview(snap('<h1>Spring menu</h1><span title="Spring menu">a</span><span title="pay rise list">b</span>'));
    expect(list).toEqual(['pay rise list']);
  });
  it('an aria-label that repeats visible text is not listed', () => {
    expect(descriptionsToReview(snap('<button aria-label="Order now">Order now</button>'))).toEqual([]);
  });
});

const DESIGN = 'd4'.repeat(8);
let state: string;
let server: http.Server;
let base: string;
let link: { id: string; key: string };

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-closed-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const made = createLink({ designId: DESIGN, snapshot: snap('<p>x</p>'), expiry: 'never', chosen: ['b1'] });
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

describe('comments closed on one link', () => {
  it('a comment gets 403 with the closed words, and nothing is written', async () => {
    expect(setCommentsOff(link.id, true)).toBe(true);
    const body = JSON.stringify({ board: 'b1', text: 'hello', name: 'Visitor' });
    const res = await fetch(`${base}/d/${link.id}/comments`, { method: 'POST', headers: { 'x-share-key': link.key, origin: 'null', 'content-type': 'application/json', 'cf-connecting-ip': '10.80.0.1' }, body });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('Comments are closed on this link.');
    const commentsFile = path.join(state, 'share', link.id, 'comments.jsonl');
    expect(existsSync(commentsFile) ? readFileSync(commentsFile, 'utf8') : '').toBe('');
  });
});
