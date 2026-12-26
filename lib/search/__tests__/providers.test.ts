import { afterEach, describe, expect, it, vi } from 'vitest';
import { notesFor, scrub, searchOwn, type OwnSearchRequest } from '../providers';

afterEach(() => vi.unstubAllGlobals());

function stub(handler: (url: string, init: RequestInit) => Response) {
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init ?? {}));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const base: OwnSearchRequest = { query: 'app router', numResults: 3, contents: 'highlights' };
const sent = (fn: ReturnType<typeof stub>) => ({ url: String(fn.mock.calls[0]?.[0]), init: fn.mock.calls[0]?.[1] as RequestInit });

describe('own-key request shapes', () => {
  it('Exa: POST to /search with x-api-key, date as ISO date-time, domains and highlights', async () => {
    const fn = stub(() => ok({ results: [{ title: 'T', url: 'https://x.test', publishedDate: '2026-01-02', highlights: ['a', 'b'] }] }));
    const hits = await searchOwn('exa', 'exa-key', { ...base, startDate: '2026-01-01', includeDomains: ['nextjs.org'], excludeDomains: ['reddit.com'] });
    const { url, init } = sent(fn);
    expect(url).toBe('https://api.exa.ai/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('exa-key');
    expect(JSON.parse(String(init.body))).toEqual({ query: 'app router', numResults: 3, includeDomains: ['nextjs.org'], excludeDomains: ['reddit.com'], startPublishedDate: '2026-01-01T00:00:00.000Z', contents: { highlights: true } });
    expect(hits).toEqual([{ title: 'T', url: 'https://x.test', publishedDate: '2026-01-02', snippet: 'a … b', text: null }]);
  });

  it('Tavily: POST to /search with a Bearer key, start_date as YYYY-MM-DD, raw text when asked', async () => {
    const fn = stub(() => ok({ results: [{ title: 'T', url: 'https://t.test', content: 'snip', raw_content: 'full', published_date: '2026-02-01' }] }));
    const hits = await searchOwn('tavily', 'tvly-1', { ...base, startDate: '2026-01-01', excludeDomains: ['x.com'], contents: 'text' });
    const { url, init } = sent(fn);
    expect(url).toBe('https://api.tavily.com/search');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tvly-1');
    expect(JSON.parse(String(init.body))).toMatchObject({ query: 'app router', max_results: 3, search_depth: 'basic', start_date: '2026-01-01', exclude_domains: ['x.com'], include_raw_content: 'text' });
    expect(hits[0]).toMatchObject({ snippet: 'snip', text: 'full', publishedDate: '2026-02-01' });
  });

  it('Brave: GET with X-Subscription-Token, count, a freshness range and text_decorations off', async () => {
    const fn = stub(() => ok({ web: { results: [{ title: 'B', url: 'https://b.test', description: 'd', extra_snippets: ['e1', 'e2'] }] } }));
    const hits = await searchOwn('brave', 'brave-1', { ...base, startDate: '2026-01-01' });
    const { url, init } = sent(fn);
    expect(url).toMatch(/^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?/);
    expect(url).toContain('q=app+router');
    expect(url).toContain('count=3');
    expect(url).toContain('text_decorations=false');
    expect(url).toMatch(/freshness=2026-01-01to\d{4}-\d{2}-\d{2}/);
    expect(init.method ?? 'GET').toBe('GET');
    expect((init.headers as Record<string, string>)['X-Subscription-Token']).toBe('brave-1');
    expect(hits[0]?.snippet).toBe('d … e1 … e2');
  });

  it('Firecrawl: POST to v2/search with a Bearer key, web source, and a US-format date range', async () => {
    const fn = stub(() => ok({ success: true, data: { web: [{ title: 'F', url: 'https://f.test', description: 'desc' }] } }));
    const hits = await searchOwn('firecrawl', 'fc-1', { ...base, startDate: '2026-01-05' });
    const { url, init } = sent(fn);
    expect(url).toBe('https://api.firecrawl.dev/v2/search');
    expect(JSON.parse(String(init.body))).toEqual({ query: 'app router', limit: 3, sources: ['web'], tbs: 'cdr:1,cd_min:01/05/2026' });
    expect(hits).toEqual([{ title: 'F', url: 'https://f.test', publishedDate: null, snippet: 'desc', text: null }]);
  });

  it('throws with the HTTP status so key rotation can react, and never echoes the key in the message', async () => {
    stub(() => new Response('bad key fc-secret-9', { status: 401 }));
    const err = (await searchOwn('firecrawl', 'fc-secret-9', base).catch((e: unknown) => e)) as { status?: number; message: string };
    expect(err.status).toBe(401);
    expect(scrub(err.message, 'fc-secret-9')).not.toContain('fc-secret-9');
  });
});

describe('notesFor: options a provider cannot honour are stated', () => {
  it('names each dropped option for Brave and Firecrawl', () => {
    const req = { includeDomains: ['a.com'], excludeDomains: ['b.com'], startDate: '2026-01-01', contents: 'text' as const };
    expect(notesFor('brave', req)).toEqual(['Brave: includeDomains was not applied.', 'Brave: excludeDomains was not applied.', 'Brave: page text is not returned; snippets only.']);
    expect(notesFor('firecrawl', { includeDomains: ['a.com'], contents: 'highlights' })).toEqual(['Firecrawl: includeDomains was not applied.']);
  });

  it('is silent for Exa when every option is supported', () => {
    expect(notesFor('exa', { includeDomains: ['a.com'], excludeDomains: ['b.com'], startDate: '2026-01-01', contents: 'text' })).toEqual([]);
  });

  it('says when FreeRouter takes only one of include or exclude domains', () => {
    expect(notesFor('freerouter', { includeDomains: ['a.com'], excludeDomains: ['b.com'], contents: 'highlights' })).toEqual([
      'FreeRouter: excludeDomains was not applied because includeDomains is set (FreeRouter takes one).',
    ]);
  });
});
