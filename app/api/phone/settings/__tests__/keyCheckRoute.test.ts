import { describe, expect, it } from 'vitest';
import { POST } from '../keys/check/route';

describe('the key check route', () => {
  it('refuses anything that is not the phone', async () => {
    const response = await POST(new Request('http://127.0.0.1/api/phone/settings/keys/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'openai' }) }));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('phone_only');
  });
});
