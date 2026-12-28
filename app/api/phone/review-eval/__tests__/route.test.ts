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
vi.mock('@/lib/code-space/eval/projectEval', () => ({
  runProjectReviewEval: async () => ({ code: 2, output: 'Put past changes in .codoptic/review-eval/cases' }),
}));

import { GET } from '../route';

beforeEach(() => { state.phone = true; });

describe('phone review eval', () => {
  it('scores a project by id, and refuses a stranger or a missing project', async () => {
    const listed = await GET(new Request('http://phone/api/phone/review-eval?projectId=proj-1'));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ code: 2 });

    state.phone = false;
    expect((await GET(new Request('http://phone/api/phone/review-eval?projectId=proj-1'))).status).toBe(403);

    state.phone = true;
    expect((await GET(new Request('http://phone/api/phone/review-eval?projectId=gone'))).status).toBe(404);
  });
});
