import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  settle: vi.fn(async (_input: unknown) => ({ status: 200, body: { ok: true } }) as { status: number; body: Record<string, unknown> }),
}));
vi.mock('@/lib/needsYou/deliveryChoice', () => ({ settleDeliveryChoice: m.settle }));

import { POST } from '../route';
import { gateValue } from '@/lib/remote/gate';

function call(body: unknown, paired = true) {
  return POST(new Request('http://gateway/api/phone/needs/delivery', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(paired ? { 'x-codoptic-phone-gate': gateValue(), 'x-codoptic-phone': 'phone-1' } : {}) },
    body: JSON.stringify(body),
  }));
}
const choice = { requestId: 'request-delivery-1', projectRoot: '/Users/someone/project', key: 'issue-7', choice: 'review' };

describe('POST /api/phone/needs/delivery', () => {
  beforeEach(() => m.settle.mockClear());

  it('refuses a caller that is not the paired phone', async () => {
    expect((await call(choice, false)).status).toBe(403);
    expect(m.settle).not.toHaveBeenCalled();
  });

  it('gives the same yes as the Mac, with the same checks, and says what happened', async () => {
    const res = await call(choice);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, said: 'Opened for review.' });
    expect(m.settle).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: '/Users/someone/project', key: 'issue-7', choice: 'review' }));
  });

  it('reports a delivery that has gone on as gone, so the list drops it', async () => {
    m.settle.mockResolvedValueOnce({ status: 409, body: { error: 'That is already done.' } });
    const res = await call({ ...choice, requestId: 'request-delivery-gone' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: 'gone', said: 'That is already done.' });
  });

  it('refuses a choice it does not know and any extra field', async () => {
    expect((await call({ ...choice, choice: 'merge' })).status).toBe(400);
    expect((await call({ ...choice, force: true })).status).toBe(400);
    expect(m.settle).not.toHaveBeenCalled();
  });
});
