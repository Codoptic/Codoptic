import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tic = vi.hoisted(() => ({ profiles: [] as Array<{ id: string; name: string }>, views: {} as Record<string, unknown> }));
const reviews = vi.hoisted(() => ({ list: [] as unknown[] }));
const research = vi.hoisted(() => ({ fail: false, rows: [] as unknown[] }));

vi.mock('@/lib/tic/store', () => ({ listTics: async () => tic.profiles }));
vi.mock('@/lib/tic/api', () => ({ ticView: async (id: string) => tic.views[id] ?? null }));
vi.mock('@/lib/code-space/runtime/codeReview', () => ({ listReviews: async () => reviews.list }));
vi.mock('@/lib/research/store', () => ({
  listRecords: async () => { if (research.fail) throw new Error('disk gone'); return research.rows; },
}));

import { needsYou } from '../collect';

let dir = '';
const saved = process.env.CODOPTIC_STATE_DIR;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'needs-src-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  tic.profiles = [];
  tic.views = {};
  reviews.list = [];
  research.fail = false;
  research.rows = [];
});
afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

const waitingApproval = { id: 'a1', tool: 'shell', target: 'npm test', createdAt: Date.now() - 60_000, status: 'waiting' };

describe('Tic in Needs you', () => {
  it('links a Tic row to that Tic, so a person with several lands on the right one', async () => {
    tic.profiles = [{ id: 'work', name: 'Work' }, { id: 'home', name: 'Home' }];
    tic.views = { work: { tics: tic.profiles, private: false, approvals: [waitingApproval], entries: [] }, home: { tics: tic.profiles, private: false, approvals: [], entries: [] } };
    const view = await needsYou();
    const row = view.groups.waiting.find((item) => item.kind === 'tic_approval');
    expect(row?.href).toBe('/tic?tic=work');
    expect(row?.who).toBe('Tic (Work)');
    expect(row?.ticId).toBe('work');
  });

  it('on the phone, a private Tic chat shows one counted line with no names or words from it', async () => {
    tic.profiles = [{ id: 'secret', name: 'Diary' }];
    tic.views = { secret: { tics: tic.profiles, private: true, approvals: [{ ...waitingApproval, tool: 'send_mail', target: 'Dr Lee about the scan' }], entries: [] } };
    const view = await needsYou({ phone: true });
    const row = view.groups.waiting.find((item) => item.kind === 'tic_private');
    expect(view.count).toBe(1);
    expect(row?.what).toBe('Tic is waiting for you on your Mac');
    expect(JSON.stringify(view)).not.toContain('Diary');
    expect(JSON.stringify(view)).not.toContain('Dr Lee');
  });
});

describe('reviews and audits', () => {
  const finished = (over: Record<string, unknown>) => ({
    id: 'rv1', title: 'Security audit: whole project', projectName: 'Codoptic', state: 'done', createdAt: Date.now() - 1000, updatedAt: Date.now() - 500, endedAt: Date.now() - 500,
    findings: [{ ruling: 'real' }, { ruling: 'dismissed' }], audit: { scope: [], parts: [], notLookedAt: [], gone: [] }, ...over,
  });

  it('a finished audit nobody opened waits in Ready to look at, and stops once opened', async () => {
    reviews.list = [finished({})];
    expect((await needsYou()).groups.ready.map((item) => item.kind)).toEqual(['review_ready']);
    reviews.list = [finished({ seenAt: Date.now() })];
    expect((await needsYou()).groups.ready).toEqual([]);
  });

  it('a failed review goes in Went wrong and can be dismissed', async () => {
    reviews.list = [finished({ state: 'failed', error: 'x' })];
    const view = await needsYou();
    expect(view.groups.wrong.map((item) => item.kind)).toEqual(['review_failed']);
    expect(view.groups.wrong[0]!.dismissable).toBe(true);
  });
});

describe('one source that cannot be read', () => {
  it('leaves the other sources shown and says which part could not be read', async () => {
    reviews.list = [{ id: 'rv1', title: 'Review of a change', projectName: 'Codoptic', state: 'done', createdAt: 1, updatedAt: Date.now(), findings: [] }];
    research.fail = true;
    const view = await needsYou();
    expect(view.unreadable).toEqual(['Research']);
    expect(view.groups.ready.map((item) => item.kind)).toEqual(['review_ready']);
  });
});
