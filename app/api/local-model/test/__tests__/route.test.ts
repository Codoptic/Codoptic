// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { POST } from '../route';

afterEach(() => vi.unstubAllGlobals());

describe('checkOutboundModelUrl', () => {
  it.each(['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://192.168.1.20:8000/v1', 'https://models.example.com/v1', 'http://[::1]:8080/v1'])(
    'allows %s',
    (url) => expect(checkOutboundModelUrl(url).ok).toBe(true),
  );
  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:169.254.169.254]/',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://[fe80::1]/',
    'file:///etc/passwd',
    'ftp://example.com/',
    'http://user:pass@localhost:11434/v1',
    'not a url',
  ])('refuses %s', (url) => expect(checkOutboundModelUrl(url).ok).toBe(false));
});

describe('POST /api/local-model/test', () => {
  const call = (body: unknown) => POST(new Request('http://127.0.0.1/api', { method: 'POST', body: JSON.stringify(body) }) as never);

  it('never calls out for a metadata address', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await call({ baseUrl: 'http://169.254.169.254/latest' });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists models from an allowed local server and does not follow redirects', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ data: [{ id: 'llama3' }] })));
    vi.stubGlobal('fetch', fetchMock);
    const res = await call({ baseUrl: 'http://localhost:11434/v1/', apiKey: 'k' });
    expect(await res.json()).toMatchObject({ ok: true, models: ['llama3'], server: { runtime: 'openai-compatible' } });
    expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('http://localhost:11434/v1/models');
  });

  it('answers 400 for a malformed body instead of throwing', async () => {
    const res = await POST(new Request('http://127.0.0.1/api', { method: 'POST', body: 'nope' }) as never);
    expect(res.status).toBe(400);
  });
});
