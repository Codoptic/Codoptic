import { describe, expect, it } from 'vitest';
import { gateValue, GATE_HEADER, PHONE_HEADER } from '@/lib/remote/gate';
import { GET, POST } from '../route';

const context = { params: Promise.resolve({ id: 'not-a-project' }) };
const phone = (init: RequestInit = {}) => ({ ...init, headers: { [GATE_HEADER]: gateValue(), [PHONE_HEADER]: 'phone-1', 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) } });

describe('the phone files route', () => {
  it('answers only a paired phone', async () => {
    expect((await GET(new Request('http://127.0.0.1/api/phone/projects/x/files'), context)).status).toBe(403);
    expect((await POST(new Request('http://127.0.0.1/api/phone/projects/x/files', { method: 'POST', body: '{}' }), context)).status).toBe(403);
  });

  it('says so for a project that is not on this Mac, and refuses a change it cannot read', async () => {
    expect((await GET(new Request('http://127.0.0.1/api/phone/projects/x/files?path=', phone()), context)).status).toBe(404);
    const bad = await POST(new Request('http://127.0.0.1/api/phone/projects/x/files', phone({ method: 'POST', body: JSON.stringify({ do: 'delete', requestId: 'request-1', path: 'a', extra: 1 }) })), context);
    expect(bad.status).toBe(400);
  });
});
