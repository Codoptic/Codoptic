// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gateValue, GATE_HEADER, PHONE_HEADER } from '@/lib/remote/gate';

vi.mock('@/lib/remote/actions', () => ({
  projectOf: vi.fn(async (id: string) => (id === 'known' ? { id: 'known', name: 'shop', folder: '~', root: '/nonexistent-project-root' } : null)),
  once: vi.fn(async (_key: string, action: () => Promise<unknown>) => action()),
}));

import { GET, POST } from '../route';

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const phone = (extra: Record<string, string> = {}) => new Headers({ [GATE_HEADER]: gateValue(), [PHONE_HEADER]: 'phone-1', ...extra });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the phone git route', () => {
  it('refuses anything that is not the paired phone', async () => {
    const answer = await GET(new Request('http://x/api/phone/projects/known/git'), context('known'));
    expect(answer.status).toBe(403);
    const posted = await POST(new Request('http://x/api/phone/projects/known/git', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }), context('known'));
    expect(posted.status).toBe(403);
  });

  it('answers 404 for a project the phone does not name, and never shows a path', async () => {
    const answer = await GET(new Request('http://x/api/phone/projects/unknown/git', { headers: phone() }), context('unknown'));
    expect(answer.status).toBe(404);
    expect(JSON.stringify(await answer.json())).not.toContain('/');
  });

  it('refuses a body that is not a known git action', async () => {
    const posted = await POST(new Request('http://x/api/phone/projects/known/git', { method: 'POST', body: JSON.stringify({ do: 'force_push', requestId: 'req-00001' }), headers: { 'content-type': 'application/json', ...Object.fromEntries(phone()) } }), context('known'));
    expect(posted.status).toBe(400);
    expect(await posted.json()).toMatchObject({ ok: false, code: 'bad_request' });
  });
});
