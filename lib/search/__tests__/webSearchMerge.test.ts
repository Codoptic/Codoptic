import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { resetDuckDuckGo } from '../duckduckgo';
import { countInWords, resetSearchState, searchWeb, searchWebMany, timeInWords, type WebSearchRequest } from '../webSearch';
import { addSearchKey, setDuckDuckGoEnabled, setSearxngSettings } from '../store';

const NAMES = ['FREE_ROUTER_API_KEY', 'FREE_ROUTER_BASE_URL', 'EXA_API_KEY', 'TAVILY_API_KEY', 'BRAVE_SEARCH_API_KEY', 'FIRECRAWL_API_KEY', 'CODOPTIC_STATE_DIR'];
const BASE = 'https://freerouter.test/v1';
const FR = `${BASE}/search`;
const EXA = 'https://api.exa.ai/search';
const DDG = 'https://html.duckduckgo.com/html/';
let state: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
  for (const n of NAMES) delete process.env[n];
  process.env.FREE_ROUTER_BASE_URL = BASE;
  state = await mkdtemp(path.join(os.tmpdir(), 'search-merge-'));
  process.env.CODOPTIC_STATE_DIR = state;
  resetKeyPools();
  resetDuckDuckGo();
  resetSearchState();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetKeyPools();
  resetDuckDuckGo();
  resetSearchState();
  await rm(state, { recursive: true, force: true });
  for (const n of NAMES) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

const req = (over: Partial<WebSearchRequest> = {}): WebSearchRequest => ({ query: 'nextjs routing', numResults: 5, readTop: 0, readMaxChars: 8000, ...over });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const hangUntilAborted = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });

function route(answers: Record<string, (init: RequestInit) => Response | Promise<Response>>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      const key = Object.keys(answers).find((k) => url.startsWith(k));
      if (!key) throw new Error(`unexpected request ${url}`);
      return answers[key]!(init ?? {});
    }),
  );
  return { calls };
}

describe('a slow source', () => {
  it('hands over to the next when the first does not answer', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('exa', 'exa-own');
    route({
      [EXA]: (init) => hangUntilAborted(init),
      [FR]: () => ok({ id: 's', model: 'tavily/search', data: [{ index: 0, title: 'FR', url: 'https://fr.test', published_date: null }] }),
    });
    // Real time on purpose: fake timers would also stall the cache's file reads, and the answer that is in time would be lost.
    const out = await searchWeb(req());
    expect(out.results.map((r) => r.url)).toEqual(['https://fr.test']);
    expect(out.attempts).toContain('Exa: too slow.');
  }, 15_000);

  it('does not wait for one that is silent once another has answered', async () => {
    await addSearchKey('exa', 'exa-own');
    await addSearchKey('tavily', 't');
    route({ [EXA]: () => ok({ results: [{ title: 'E', url: 'https://e.test' }] }), 'https://api.tavily.com/search': (init) => hangUntilAborted(init) });
    const from = Date.now();
    const out = await searchWeb(req({ wide: true }));
    expect(out.results.map((r) => r.url)).toEqual(['https://e.test']);
    expect(out.notes).toContain('Tavily: too slow, left out.');
    expect(Date.now() - from).toBeLessThan(6_000);
  }, 15_000);
});

describe('how many sources are asked at once', () => {
  it('asks at most three at the same time', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await addSearchKey('exa', 'e');
    await addSearchKey('tavily', 't');
    await addSearchKey('brave', 'b');
    await addSearchKey('firecrawl', 'f');
    let active = 0;
    let peak = 0;
    const slow = async (body: unknown) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return ok(body);
    };
    route({
      [EXA]: () => slow({ results: [{ title: 'E', url: 'https://e.test' }] }),
      'https://api.tavily.com/search': () => slow({ results: [{ title: 'T', url: 'https://t.test' }] }),
      'https://api.search.brave.com/': () => slow({ web: { results: [{ title: 'B', url: 'https://b.test' }] } }),
      'https://api.firecrawl.dev/': () => slow({ data: { web: [{ title: 'F', url: 'https://f.test' }] } }),
      [FR]: () => slow({ id: 's', model: 'x', data: [{ index: 0, title: 'R', url: 'https://r.test', published_date: null }] }),
    });
    const out = await searchWeb(req({ wide: true }));
    expect(peak).toBe(3);
    // FreeRouter only stands in when the person's own keys fail.
    expect(out.results.map((r) => r.url).sort()).toEqual(['https://b.test', 'https://e.test', 'https://f.test', 'https://t.test']);
  });
});

describe('DuckDuckGo beside the others', () => {
  it('is asked only when switched on, and a bot check pauses it for a while', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await setDuckDuckGoEnabled(true);
    const fr = () => ok({ id: 's', model: 'x', data: [{ index: 0, title: 'R', url: 'https://r.test', published_date: null }] });
    const { calls } = route({ [FR]: fr, [DDG]: () => new Response('bot check', { status: 202 }) });
    const first = await searchWeb(req());
    expect(calls.some((c) => c.startsWith(DDG))).toBe(true);
    expect(first.attempts.join(' ')).toMatch(/DuckDuckGo/);
    calls.length = 0;
    const second = await searchWeb(req({ query: 'another query' }));
    expect(calls.some((c) => c.startsWith(DDG))).toBe(false);
    expect(second.notes).toContain('DuckDuckGo: did not answer lately, left out for now.');
  });

  it('is never asked when pinned to one provider', async () => {
    await addSearchKey('exa', 'exa-own');
    await setDuckDuckGoEnabled(true);
    const { calls } = route({ [EXA]: () => ok({ results: [{ title: 'E', url: 'https://e.test' }] }) });
    await searchWeb(req({ provider: 'exa' }));
    expect(calls.some((c) => c.startsWith(DDG))).toBe(false);
  });
});

describe('a typed SearXNG address', () => {
  it('is asked beside the others, and its engines are named on each result', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await setSearxngSettings({ address: 'https://search.example.net/' });
    const { calls } = route({
      'https://search.example.net/search': () => ok({ results: [{ url: 'https://s.test/a', title: 'S', content: 'c', engines: ['google'] }] }),
      [FR]: () => ok({ id: 's', model: 'x', data: [{ index: 0, title: 'R', url: 'https://r.test', published_date: null }] }),
    });
    const out = await searchWeb(req());
    expect(calls.some((c) => c.startsWith('https://search.example.net/search?'))).toBe(true);
    expect(out.results.find((r) => r.url === 'https://s.test/a')!.sources).toEqual(['SearXNG: google']);
  });

  it('a SearXNG that refuses does not sink the search', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    await setSearxngSettings({ address: 'http://127.0.0.1:9999' });
    route({
      'http://127.0.0.1:9999/search': () => new Response('no', { status: 403 }),
      [FR]: () => ok({ id: 's', model: 'x', data: [{ index: 0, title: 'R', url: 'https://r.test', published_date: null }] }),
    });
    const out = await searchWeb(req());
    expect(out.results).toHaveLength(1);
    expect(out.attempts[0]).toMatch(/^SearXNG: .*JSON format/);
  });
});

describe('searchWebMany', () => {
  it('merges several queries into one list and says how each one did', async () => {
    process.env.FREE_ROUTER_API_KEY = 'fr-key';
    route({
      [FR]: (init) => {
        const body = JSON.parse(String(init.body)) as { query: string };
        if (body.query === 'broken') return new Response('gone', { status: 500 });
        return ok({ id: 's', model: 'x', data: [{ index: 0, title: 'Shared', url: 'https://shared.test/?utm_source=a', published_date: null }] });
      },
    });
    const out = await searchWebMany(['first', 'broken', 'first'], { numResults: 5, readTop: 0, readMaxChars: 8000 });
    expect(out.perQuery.map((q) => q.query)).toEqual(['first', 'broken']);
    expect(out.perQuery.find((q) => q.query === 'broken')!.error).toBeTruthy();
    expect(out.results).toHaveLength(1);
    expect(out.results[0]!.url).toBe('https://shared.test/?utm_source=a');
  });

  it('refuses an empty list of queries', async () => {
    await expect(searchWebMany(['  '], { numResults: 5, readTop: 0, readMaxChars: 8000 })).rejects.toThrow('at least one search query');
  });
});

describe('Test button wording', () => {
  it('reports counts and time in words', () => {
    expect(countInWords(0)).toBe('no results');
    expect(countInWords(1)).toBe('one result');
    expect(countInWords(3)).toBe('three results');
    expect(countInWords(25)).toBe('25 results');
    expect(timeInWords(400)).toBe('under a second');
    expect(timeInWords(1000)).toBe('one second');
    expect(timeInWords(2600)).toBe('3 seconds');
  });
});
