// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  phoneLevel: 'auto_safe_tools' as 'suggest_only' | 'auto_safe_tools',
  review: null as Record<string, unknown> | null,
  run: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => ({ phoneId: 'p', confirmed: null }),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/actions', () => ({
  phoneProjects: async () => [{ id: 'proj-1', name: 'shop', root: '/work/shop' }],
}));
vi.mock('@/lib/remote/phonePolicy', () => ({ phoneAutonomy: () => state.phoneLevel }));
vi.mock('@/lib/code-space/runtime/detachedRun', () => ({
  startDetachedRun: async (input: Record<string, unknown>) => {
    state.run = input;
    return { ok: true, runId: 'run-fix-1' };
  },
}));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => null }));
vi.mock('@/lib/code-space/runtime/codeReview', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-space/runtime/codeReview')>('@/lib/code-space/runtime/codeReview');
  return {
    ...actual,
    loadReview: async (id: string) => (state.review && id === state.review.id ? state.review : null),
    listReviews: async () => (state.review ? [state.review] : []),
    reviewStore: {
      ...actual.reviewStore,
      update: async (_id: string, change: (record: Record<string, unknown>) => void) => {
        change(state.review as Record<string, unknown>);
        return state.review;
      },
    },
  };
});

import { POST } from '../route';

const review = (autonomy?: 'suggest_only' | 'auto_safe_tools') => ({
  id: 'rev-fix-1', projectRoot: '/work/shop', projectName: 'shop', source: { kind: 'uncommitted' }, title: 'Uncommitted changes',
  state: 'done', stage: 'Finished', createdAt: 1, updatedAt: 1, pid: 1, files: ['a.ts'], notReviewed: [], reviewers: { asked: 1, answered: 1 },
  findings: [{ title: 'Off by one', problem: 'skips the last row', severity: 'high', file: 'a.ts', line: 4, ruling: 'real' }],
  ...(autonomy ? { autonomy } : {}),
});

const fix = (id = 'rev-fix-1') => POST(new Request(`http://phone/api/phone/reviews/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fix: true }) }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  state.phoneLevel = 'auto_safe_tools';
  state.run = null;
  state.review = review('suggest_only');
});

describe('the phone starts a fix at the stricter of its own level and the review\'s', () => {
  it('does not give a review started as review-each-change more freedom from the phone', async () => {
    const answer = await fix();
    expect(answer.status).toBe(202);
    expect(state.run).toMatchObject({ autonomy: 'suggest_only' });
    expect((state.review as { fix?: { autonomy?: string } }).fix).toMatchObject({ autonomy: 'suggest_only' });
  });

  it('follows the phone when the phone is the stricter one', async () => {
    state.review = review('auto_safe_tools');
    state.phoneLevel = 'suggest_only';
    expect((await fix()).status).toBe(202);
    expect(state.run).toMatchObject({ autonomy: 'suggest_only' });
  });

  it('gives a review stored before the approval setting existed the suggest-only level', async () => {
    state.review = review();
    expect((await fix()).status).toBe(202);
    expect(state.run).toMatchObject({ autonomy: 'suggest_only' });
  });
});
