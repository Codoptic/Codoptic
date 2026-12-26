import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DDG_CACHE_MS, DDG_MIN_GAP_MS, DuckDuckGoError, duckDuckGoSearch, parseDuckDuckGoHtml, resetDuckDuckGo } from '../duckduckgo';

const FIXTURE = path.join(__dirname, 'fixtures', 'duckduckgo-results.html');
const page = () => readFile(FIXTURE, 'utf8');

beforeEach(() => {
  resetDuckDuckGo();
});

describe('parseDuckDuckGoHtml', () => {
  it('reads titles, decoded targets and snippets from a saved page, and drops non-http targets', async () => {
    const results = parseDuckDuckGoHtml(await page());
    expect(results).toEqual([
      { title: 'Next.js & App Router', url: 'https://nextjs.org/docs/app', snippet: 'The App Router is the current routing model.' },
      { title: 'Vitest "guide"', url: 'https://vitest.dev/', snippet: 'A Vite-native test runner.' },
    ]);
  });

  it('treats a challenge page as an error, never as an empty result', () => {
    const html = '<html><div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div></html>';
    expect(() => parseDuckDuckGoHtml(html)).toThrow(DuckDuckGoError);
    try {
      parseDuckDuckGoHtml(html);
    } catch (err) {
      expect((err as DuckDuckGoError).code).toBe('challenge');
    }
  });

  it('treats a page with no recognised results as unparseable, not empty', () => {
    try {
      parseDuckDuckGoHtml('<html><body><p>Something new</p></body></html>');
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as DuckDuckGoError).code).toBe('unparseable');
    }
  });

  it('returns an empty list only when the page says there are no results', () => {
    expect(parseDuckDuckGoHtml('<html><div class="no-results">No results.</div></html>')).toEqual([]);
  });
});

describe('duckDuckGoSearch', () => {
  function fakeClock() {
    let now = 1_000_000;
    const sleeps: number[] = [];
    return {
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
      },
      advance: (ms: number) => {
        now += ms;
      },
      sleeps,
    };
  }

  it('makes one request, spaces the next one two seconds later, and serves a repeat from the 15 minute cache', async () => {
    const html = await page();
    const fetchImpl = vi.fn(async () => new Response(html, { status: 200 }));
    const clock = fakeClock();
    const opts = { fetchImpl: fetchImpl as unknown as typeof fetch, now: clock.now, sleep: clock.sleep };

    await duckDuckGoSearch('nextjs app router', opts);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await duckDuckGoSearch('vitest guide', opts);
    expect(clock.sleeps).toEqual([DDG_MIN_GAP_MS]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    await duckDuckGoSearch('nextjs app router', opts);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    clock.advance(DDG_CACHE_MS + 1);
    await duckDuckGoSearch('nextjs app router', opts);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('sends a clear identifying user agent, not a browser disguise', async () => {
    const fetchImpl = vi.fn(async () => new Response(await page(), { status: 200 }));
    await duckDuckGoSearch('x', { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => 5_000_000, sleep: async () => undefined });
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['User-Agent']).toMatch(/^Codoptic\/1\.0/);
  });

  it('reports an HTTP refusal as an error with its status', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 202 }));
    await expect(duckDuckGoSearch('x', { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => 9_000_000, sleep: async () => undefined })).rejects.toMatchObject({ code: 'challenge', status: 202 });
  });

  it('does not cache a challenged page', async () => {
    const fetchImpl = vi.fn(async () => new Response('<div class="anomaly-modal"></div>', { status: 200 }));
    const opts = { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => 7_000_000, sleep: async () => undefined };
    await expect(duckDuckGoSearch('y', opts)).rejects.toMatchObject({ code: 'challenge' });
    await expect(duckDuckGoSearch('y', opts)).rejects.toMatchObject({ code: 'challenge' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
