// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  phone: true,
  started: null as unknown,
  review: { id: 'rev-1', projectRoot: '/work/shop', projectName: 'shop', source: { kind: 'uncommitted' }, title: 'Uncommitted changes', state: 'done', stage: 'Finished', createdAt: 1, updatedAt: 1, pid: 1, files: ['a.ts'], notReviewed: [], reviewers: { asked: 1, answered: 1 }, findings: [{ title: 'Off by one', problem: 'skip', severity: 'high', file: 'a.ts', line: 4, ruling: 'real' }] } as Record<string, unknown>,
  stopped: false,
}));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/actions', () => ({
  projectOf: async (id: string) => (id === 'proj-1' ? { id, name: 'shop', root: '/work/shop' } : null),
  phoneProjects: async () => [{ id: 'proj-1', name: 'shop', root: '/work/shop' }],
}));
vi.mock('@/lib/remote/inbox', () => ({ isLive: () => true }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({
  readRunRecord: async (id: string) => (id === 'run-1' ? { projectRoot: '/work/shop', projectName: 'shop', model: 'fr-code' } : null),
}));
vi.mock('@/lib/code-space/runtime/run/shared', () => ({
  resolveProviderCredentials: async () => ({ apiKey: 'k' }),
}));
vi.mock('@/lib/code-space/runtime/codeReview', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-space/runtime/codeReview')>('@/lib/code-space/runtime/codeReview');
  return {
    ...actual,
    startReview: async (input: unknown) => {
      state.started = input;
      return { review: { id: 'rev-1' }, finished: Promise.resolve() };
    },
    listReviews: async () => [state.review],
    loadReview: async (id: string) => (id === 'rev-1' ? state.review : null),
    stopReview: () => {
      state.stopped = true;
      return true;
    },
  };
});

import { GET, POST } from '../route';
import { GET as readOne, POST as stopOne } from '../[id]/route';

beforeEach(() => {
  state.phone = true;
  state.started = null;
  state.stopped = false;
});

const post = (body: unknown) => POST(new Request('http://phone/api/phone/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

describe('phone reviews', () => {
  it('starts a review of the named project or run, and refuses a stranger or a missing project', async () => {
    const started = await post({ projectId: 'proj-1', source: { kind: 'uncommitted' }, model: 'fr-code' });
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({ id: 'rev-1' });
    expect(state.started).toMatchObject({ projectRoot: '/work/shop', projectName: 'shop', source: { kind: 'uncommitted' } });

    const security = await post({ projectId: 'proj-1', source: { kind: 'uncommitted' }, focus: 'security', model: 'fr-code' });
    expect(security.status).toBe(202);
    expect(state.started).toMatchObject({ projectRoot: '/work/shop', source: { kind: 'uncommitted' }, focus: 'security' });

    const fromRun = await post({ runId: 'run-1' });
    expect(fromRun.status).toBe(202);
    expect(state.started).toMatchObject({ projectRoot: '/work/shop', source: { kind: 'uncommitted' } });

    state.phone = false;
    expect((await post({ projectId: 'proj-1', source: { kind: 'uncommitted' } })).status).toBe(403);

    state.phone = true;
    expect((await post({ projectId: 'gone', source: { kind: 'uncommitted' } })).status).toBe(404);
  });

  it('lists and reads a review without the folder, and stops one that is running', async () => {
    const listed = await GET(new Request('http://phone/api/phone/reviews'));
    expect(listed.status).toBe(200);
    const body = await listed.json() as { reviews: Array<Record<string, unknown>> };
    expect(body.reviews[0]).toMatchObject({ id: 'rev-1', title: 'Uncommitted changes' });
    expect(body.reviews[0]).not.toHaveProperty('projectRoot');
    expect(body.reviews[0]).not.toHaveProperty('pid');

    const one = await readOne(new Request('http://phone/api/phone/reviews/rev-1'), { params: Promise.resolve({ id: 'rev-1' }) });
    expect(one.status).toBe(200);
    expect((await one.json() as { review: Record<string, unknown> }).review).not.toHaveProperty('projectRoot');

    const stopped = await stopOne(new Request('http://phone/api/phone/reviews/rev-1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stop: true }) }), { params: Promise.resolve({ id: 'rev-1' }) });
    expect(stopped.status).toBe(200);
    expect(state.stopped).toBe(true);
  });
});
