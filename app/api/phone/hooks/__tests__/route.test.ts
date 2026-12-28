// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ phone: true }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/actions', () => ({
  projectOf: async (id: string) => (id === 'proj-1' ? { id, name: 'shop', root: '/work/shop' } : null),
}));
vi.mock('@/lib/code-space/runtime/userHooks', () => ({
  loadUserHooks: async () => ({ hooks: [], pinned: { trusted: true }, }),
  listedHooks: () => [{ event: 'Stop', command: 'echo done' }],
  unrunHookEvents: () => [],
}));

import { GET } from '../route';

beforeEach(() => { state.phone = true; });

describe('phone hooks', () => {
  it('lists a project\'s hooks by id, and refuses a stranger or a missing project', async () => {
    const listed = await GET(new Request('http://phone/api/phone/hooks?projectId=proj-1'));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ trusted: true, hooks: [{ event: 'Stop', command: 'echo done' }] });

    state.phone = false;
    expect((await GET(new Request('http://phone/api/phone/hooks?projectId=proj-1'))).status).toBe(403);

    state.phone = true;
    expect((await GET(new Request('http://phone/api/phone/hooks?projectId=gone'))).status).toBe(404);
  });
});
