import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { resetDuckDuckGo } from '../duckduckgo';
import { resetSearchState, SearchUnavailableError, searchWeb, type WebSearchRequest } from '../webSearch';
import { addSearchKey, setDuckDuckGoEnabled } from '../store';

const NAMES = ['FREE_ROUTER_API_KEY', 'FREE_ROUTER_BASE_URL', 'EXA_API_KEY', 'TAVILY_API_KEY', 'BRAVE_SEARCH_API_KEY', 'FIRECRAWL_API_KEY', 'CODOPTIC_STATE_DIR'];
const BASE = 'https://freerouter.test/v1';
let state: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
  for (const n of NAMES) delete process.env[n];
  process.env.FREE_ROUTER_BASE_URL = BASE;
  state = await mkdtemp(path.join(os.tmpdir(), 'search-chain-'));
  process.env.CODOPTIC_STATE_DIR = state;
  resetKeyPools();
  resetDuckDuckGo();
  resetSearchState();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  resetKeyPools();
  resetDuckDuckGo();
  await rm(state, { recursive: true, force: true });
  for (const n of NAMES) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

const req = (over: Partial<WebSearchRequest> = {}): WebSearchRequest => ({ query: 'nextjs routing', numResults: 5, readTop: 0, readMaxChars: 8000, ...over });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Routes each URL to an answer; records every URL that was called. */
function route(answers: Record<string, (init: RequestInit) => Response>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(answers).find((k) => url.startsWith(k));
    if (!key) throw new Error(`unexpected request ${url}`);
    return answers[key]!(init ?? {});
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

const EXA = 'https://api.exa.ai/search';
const FR = `${BASE}/search`;

describe('searchWeb order: own keys, then FreeRouter, then DuckDuckGo', () => {
  it('asks the own Exa key and FreeRouter at once, and merges what both return', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('exa', 'exa-own');
    const { calls } = route({
      [EXA]: () => ok({ results: [{ title: 'Doc', url: 'https://d.test/?utm_source=x', highlights: ['h'] }] }),
      [FR]: () => ok({ id: 's', model: 'exa/search', data: [{ index: 0, title: 'Doc', url: 'https://www.d.test', published_date: null }] }),
    });
    const out = await searchWeb(req());
    expect(calls.sort()).toEqual([EXA, FR].sort());
    expect(out.backend).toBe('Exa (your key) + FreeRouter (exa/search)');
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ title: 'Doc', highlights: 'h', sources: ['Exa', 'FreeRouter'] });
  });

  it('skips a provider with no key and moves to FreeRouter', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    const { calls } = route({ [FR]: () => ok({ id: 's', model: 'tavily/search', data: [{ index: 0, title: 'FR', url: 'https://fr.test', published_date: null }] }) });
    const out = await searchWeb(req());
    expect(calls).toEqual([FR]);
    expect(out.backend).toBe('FreeRouter (tavily/search)');
    expect(out.attempts).toEqual([]);
  });

  it('moves on when an own key is rejected, and records why', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('exa', 'exa-bad');
    route({
      [EXA]: () => new Response('no', { status: 401 }),
      [FR]: () => ok({ id: 's', model: 'exa/search', data: [] }),
    });
    const out = await searchWeb(req());
    expect(out.backend).toBe('FreeRouter (exa/search)');
    expect(out.attempts).toEqual(['Exa: HTTP 401: no.']);
  });

  it('records the failed own attempt in the outcome when FreeRouter then answers', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('exa', 'exa-bad');
    route({ [EXA]: () => new Response('no', { status: 500 }), [FR]: () => ok({ id: 's', model: 'exa/search', data: [] }) });
    const out = await searchWeb(req());
    expect(out.attempts).toEqual(['Exa: HTTP 500: no.']);
  });

  it('uses DuckDuckGo last, only when switched on, and labels it experimental', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await setDuckDuckGoEnabled(true);
    const html = '<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fz.test%2F">Z</a><a class="result__snippet">zz</a>';
    const { calls } = route({
      [FR]: () => new Response('gone', { status: 404 }),
      'https://html.duckduckgo.com/html/': () => new Response(html, { status: 200 }),
    });
    const out = await searchWeb(req({ startDate: '2026-01-01' }), {});
    expect(calls.at(-1)).toMatch(/^https:\/\/html\.duckduckgo\.com/);
    expect(out.backend).toBe('DuckDuckGo (experimental, unofficial)');
    expect(out.results[0]).toMatchObject({ title: 'Z', url: 'https://z.test/' });
    expect(out.notes).toContain('DuckDuckGo: start date was not applied.');
  });

  it('keeps DuckDuckGo out of the chain while it is off', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    const { calls } = route({ [FR]: () => new Response('gone', { status: 404 }) });
    await expect(searchWeb(req())).rejects.toMatchObject({ status: 404 });
    expect(calls.some((c) => c.includes('duckduckgo'))).toBe(false);
  });

  it('keeps FreeRouter-only failures as they were, with the original error', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    route({ [FR]: () => new Response('gone', { status: 404 }) });
    await expect(searchWeb(req())).rejects.toMatchObject({ status: 404 });
  });

  it('says so when no backend is set up at all', async () => {
    const err = await searchWeb(req()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SearchUnavailableError);
    expect((err as Error).message).toBe('No search provider is set up.');
  });

  it('a pinned provider with no key does not fall through to other providers', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('tavily', 'tvly-own');
    const { calls } = route({ [FR]: () => ok({ id: 's', model: 'exa/search', data: [] }) });
    await expect(searchWeb(req({ provider: 'brave' }))).rejects.toThrow('Brave: no key.');
    expect(calls).toEqual([]);
  });
});

describe('option handling in the outcome', () => {
  it('states options that the own provider cannot honour', async () => {
    await addSearchKey('brave', 'brave-own');
    route({ 'https://api.search.brave.com/': () => ok({ web: { results: [{ title: 'B', url: 'https://b.test', description: 'x' }] } }) });
    const out = await searchWeb(req({ includeDomains: ['a.com'], contents: 'text' }));
    expect(out.notes).toEqual(['Brave: includeDomains was not applied.', 'Brave: page text is not returned; snippets only.']);
  });

  it('reads top pages with FreeRouter, and says so when FreeRouter is not set up', async () => {
    await addSearchKey('exa', 'exa-own');
    route({ [EXA]: () => ok({ results: [{ title: 'A', url: 'https://a.test' }] }) });
    const out = await searchWeb(req({ readTop: 1 }));
    expect(out.notes).toEqual(['Pages were not read: reading needs FreeRouter.']);
    expect(out.results[0]?.page).toBeUndefined();
  });
});
