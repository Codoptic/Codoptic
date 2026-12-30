/** The set up route: the plan is read without changing anything, and a POST without a yes starts nothing. */
import { describe, expect, it } from 'vitest';
import { POST } from '@/app/api/pictures/setup/route';

const post = (body: unknown) => POST(new Request('http://localhost/api/pictures/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

describe('the set up route', () => {
  it('starts nothing without a yes', async () => {
    const res = await post({ approve: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ started: false });
  });

  it('refuses a body without the yes field', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
  });
});
