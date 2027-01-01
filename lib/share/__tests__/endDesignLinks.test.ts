// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { POST } from '@/app/api/codesign/[id]/share/route';
import { createLink, listLinks } from '../store';

let state: string;
const before = process.env.CODOPTIC_STATE_DIR;
beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'end-links-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(() => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  rmSync(state, { recursive: true, force: true });
});

it('"End all links" in one design\u2019s panel leaves the other designs\u2019 links open', async () => {
  const snapshot = { title: 'Menu', revision: 1, boards: [], assets: {} } as unknown as Parameters<typeof createLink>[0]['snapshot'];
  const mine = '0123456789abcdef';
  const other = 'fedcba9876543210';
  createLink({ designId: mine, snapshot, expiry: 'never' });
  createLink({ designId: mine, snapshot, expiry: 'never' });
  createLink({ designId: other, snapshot, expiry: 'never' });
  const answer = await POST(new Request('http://127.0.0.1/api', { method: 'POST', body: JSON.stringify({ action: 'endAll' }) }), { params: Promise.resolve({ id: mine }) });
  expect(await answer.json()).toEqual({ ended: 2 });
  expect(listLinks(mine).every((link) => link.endedAt !== null)).toBe(true);
  expect(listLinks(other).map((link) => link.endedAt)).toEqual([null]);
});
