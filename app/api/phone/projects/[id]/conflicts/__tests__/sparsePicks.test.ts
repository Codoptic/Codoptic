/** The phone's conflict screen: the same empty-slot rule as the Mac, so a pick sent with a null first slot is not refused. */
import { afterEach, describe, expect, it, vi } from 'vitest';
// The folder is this checkout: a git repository with no merge open, so the screen reads it without writing.

vi.mock('@/lib/remote/gate', () => ({ phoneCaller: () => ({ phoneId: 'p', confirmed: null }), notThePhone: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/remote/actions', () => ({ projectOf: async () => ({ root: process.cwd() }) }));

import { POST } from '../../../[id]/conflicts/route';

afterEach(() => vi.clearAllMocks());

const post = (request: unknown) =>
  POST(new Request('http://localhost/api/phone/projects/p1/conflicts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: { kind: 'folder' }, request }),
  }), { params: Promise.resolve({ id: 'p1' }) });

describe('merge conflict picks from the phone', () => {
  it('accepts a list whose first conflict is not picked yet (sent as null)', async () => {
    const res = await post({ action: 'preview', path: 'a.txt', choices: [null, { pick: 'ours' }] });
    expect(res.status).not.toBe(400);
  });

  it('still refuses a pick it does not know', async () => {
    const res = await post({ action: 'preview', path: 'a.txt', choices: [{ pick: 'bogus' }] });
    expect(res.status).toBe(400);
  });
});
