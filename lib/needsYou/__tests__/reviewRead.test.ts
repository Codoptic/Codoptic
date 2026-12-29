// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => ({ phoneId: 'p', confirmed: null }),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/actions', () => ({
  phoneProjects: async () => [{ id: 'proj-1', name: 'shop', root: '/work/shop' }],
}));

import { GET as macGet } from '@/app/api/code-space/reviews/[id]/route';
import { GET as phoneGet } from '@/app/api/phone/reviews/[id]/route';
import { reviewStore } from '@/lib/code-space/runtime/codeReview';
import { deleteReview } from '@/lib/code-space/runtime/securityAudit';
import { needsYou } from '../collect';

let dir = '';
const saved = process.env.CODOPTIC_STATE_DIR;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'needs-read-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

let counter = 0;
async function finishedReview() {
  const now = Date.now();
  counter += 1;
  const id = `ab${String(counter).padStart(10, '0')}`;
  await reviewStore.create({
    id, projectRoot: '/work/shop', projectName: 'shop', source: { kind: 'uncommitted' }, title: 'Uncommitted changes',
    state: 'done', stage: 'Finished', createdAt: now, updatedAt: now, endedAt: now, pid: process.pid, files: ['a.ts'], notReviewed: [],
    reviewers: { asked: 1, answered: 1 }, findings: [{ title: 'Off by one', problem: 'skips', severity: 'high', file: 'a.ts', line: 4, ruling: 'real' }],
  } as never);
  return id;
}
const waiting = async (id: string) => (await needsYou({ phone: true })).groups.ready.some((item) => item.reviewId === id);
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe('a finished review leaves Needs you only when it is opened or deleted', () => {
  it('is listed until the Mac opens it', async () => {
    const id = await finishedReview();
    expect(await waiting(id)).toBe(true);
    await macGet(new Request(`http://mac/api/code-space/reviews/${id}`), params(id));
    expect(await waiting(id)).toBe(false);
  });

  it('leaves Needs you when the phone opens it', async () => {
    const id = await finishedReview();
    expect(await waiting(id)).toBe(true);
    const answer = await phoneGet(new Request(`http://phone/api/phone/reviews/${id}`), params(id));
    expect(answer.status).toBe(200);
    expect(await waiting(id)).toBe(false);
  });

  it('is not taken off by merely being listed', async () => {
    const id = await finishedReview();
    await needsYou({ phone: true });
    await needsYou();
    expect(await waiting(id)).toBe(true);
  });

  it('leaves Needs you when it is deleted', async () => {
    const id = await finishedReview();
    expect(await waiting(id)).toBe(true);
    const removed = await deleteReview(id);
    expect(removed.ok).toBe(true);
    expect(await waiting(id)).toBe(false);
  });
});
