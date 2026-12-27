import { describe, expect, it } from 'vitest';
import { POST } from '../[id]/followup/route';

const context = (id: string) => ({ params: Promise.resolve({ id }) });

describe('the phone follow-up route', () => {
  it('refuses anything that is not the phone', async () => {
    const response = await POST(new Request('http://127.0.0.1/api/phone/research/r1/followup', { method: 'POST', body: '{}' }), context('r1'));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('phone_only');
  });
});
