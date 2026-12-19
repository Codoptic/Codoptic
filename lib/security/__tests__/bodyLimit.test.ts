import { describe, expect, it } from 'vitest';
import { BODY_LIMITS, readBodyLimited, readJsonBody } from '../bodyLimit';

// Audit API-9 and L-5: bodies are refused past their cap before they are buffered whole.

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request('http://127.0.0.1/x', { method: 'POST', body, headers });
}

describe('readJsonBody caps', () => {
  it('reads a small body', async () => {
    const result = await readJsonBody(post('{"scope":"session"}'), BODY_LIMITS.decision);
    expect(result).toEqual({ ok: true, value: { scope: 'session' } });
  });

  it('refuses a body whose declared length is over the cap, with 413', async () => {
    // Request refuses to set content-length, so a stand-in request carries the declared header.
    const declared = { headers: new Headers({ 'content-length': String(BODY_LIMITS.decision + 1) }), body: null } as unknown as Request;
    const result = await readJsonBody(declared, BODY_LIMITS.decision);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it('refuses a streamed body that grows past the cap, with 413', async () => {
    const big = 'x'.repeat(BODY_LIMITS.decision + 10);
    const result = await readJsonBody(post(`{"reason":"${big}"}`), BODY_LIMITS.decision);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it('reads a malformed body as null, as before, so the route answers 400', async () => {
    const result = await readJsonBody(post('{not json'), BODY_LIMITS.decision);
    expect(result).toEqual({ ok: true, value: null });
  });
});

describe('readBodyLimited', () => {
  it('returns the bytes of a body under the cap', async () => {
    const result = await readBodyLimited(post('hello'), 100);
    expect(result.ok && result.bytes.toString('utf8')).toBe('hello');
  });

  it('refuses a body over the cap, before buffering it whole', async () => {
    const result = await readBodyLimited(post('x'.repeat(200)), 100);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });
});
