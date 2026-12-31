import { describe, expect, it } from 'vitest';
import { requiresApprovalAuthority } from '@/lib/security/approvalAuthority';
import { POST } from '@/app/api/ask-key/route';

const post = (body: unknown) => POST(new Request('http://127.0.0.1:3230/api/ask-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

describe('the ask box route', () => {
  it('needs the page approval for every change, as Mac apps do', () => {
    expect(requiresApprovalAuthority('/api/ask-key')).toBe(true);
  });

  it('refuses an unknown field, so nothing else can be switched through it', async () => {
    const response = await post({ do: 'set', on: true, sendAll: true });
    expect(response.status).toBe(400);
  });

  it.runIf(process.platform === 'darwin')('refuses a shortcut that cannot be read, and changes nothing', async () => {
    const response = await post({ do: 'set', shortcut: 'space' });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toMatch(/Command, Option or Control/);
  });
});
