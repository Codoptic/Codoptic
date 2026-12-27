import { describe, expect, it } from 'vitest';
import { POST } from '../route';

describe('the phone health route', () => {
  it('refuses anything that is not the phone, and runs no check for it', async () => {
    const response = await POST(new Request('http://127.0.0.1/api/phone/health', { method: 'POST' }));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('phone_only');
  });
});
