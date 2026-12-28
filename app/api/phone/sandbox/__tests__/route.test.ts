// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ phone: true }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));

import { GET } from '../route';

beforeEach(() => { state.phone = true; });

describe('phone sandbox', () => {
  it('says whether the shell sandbox is on, and refuses a stranger', async () => {
    const listed = await GET(new Request('http://phone/api/phone/sandbox'));
    expect(listed.status).toBe(200);
    expect((await listed.json() as { summary?: string }).summary).toMatch(/sandbox/i);

    state.phone = false;
    expect((await GET(new Request('http://phone/api/phone/sandbox'))).status).toBe(403);
  });
});
