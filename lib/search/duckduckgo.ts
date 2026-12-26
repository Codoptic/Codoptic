/**
 * EXPERIMENTAL, UNOFFICIAL: DuckDuckGo's HTML results page, read as a last resort when no key or FreeRouter answers.
 * DuckDuckGo publishes no search API for this, so the page layout can change and requests can be challenged at any time.
 * A challenge or a page that cannot be parsed is an error, never an empty result. Off unless switched on in Settings.
 */

export interface DdgResult {
  title: string;
  url: string;
  snippet: string;
}

export type DdgErrorCode = 'challenge' | 'unparseable' | 'http' | 'network';

export class DuckDuckGoError extends Error {
  code: DdgErrorCode;
  status?: number;
  constructor(code: DdgErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DuckDuckGoError';
    this.code = code;
    this.status = status;
  }
}

const ENDPOINT = 'https://html.duckduckgo.com/html/';
export const DDG_MIN_GAP_MS = 2_000;
export const DDG_CACHE_MS = 15 * 60_000;
/** Says who is asking. This does not imitate a browser, so a refusal stays a refusal. */
const USER_AGENT = 'Codoptic/1.0 (experimental search fallback; contact the local owner)';

const cache = new Map<string, { at: number; results: DdgResult[] }>();
let lastRequestAt = Number.NEGATIVE_INFINITY;
let queue: Promise<unknown> = Promise.resolve();

/** Test hook: forget the cache and the spacing. */
export function resetDuckDuckGo(): void {
  cache.clear();
  lastRequestAt = Number.NEGATIVE_INFINITY;
  queue = Promise.resolve();
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', '#x27': "'", '#39': "'", lt: '<', gt: '>', nbsp: ' ' };
function clean(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x27|#39|amp|quot|lt|gt|nbsp);/g, (_, name: string) => ENTITIES[name] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The real target sits in the `uddg` parameter of DuckDuckGo's redirect link. Only http(s) targets are kept. */
function targetUrl(href: string): string | null {
  const decoded = href.replace(/&amp;/g, '&');
  let url: URL;
  try {
    url = new URL(decoded, 'https://duckduckgo.com');
  } catch {
    return null;
  }
  const target = url.pathname.startsWith('/l/') ? url.searchParams.get('uddg') : url.href;
  if (!target) return null;
  try {
    const parsed = new URL(target);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Reads titles, targets and snippets from a saved results page. Throws on a challenge or an unrecognised layout. */
export function parseDuckDuckGoHtml(html: string): DdgResult[] {
  if (/anomaly-modal|challenge-form|bots use DuckDuckGo too/i.test(html)) {
    throw new DuckDuckGoError('challenge', 'DuckDuckGo asked for a bot check. No results were read.');
  }
  const titles = [...html.matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  const snippets = [...html.matchAll(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/g)];
  if (!titles.length) {
    if (/class="[^"]*no-results|No results\./.test(html)) return [];
    throw new DuckDuckGoError('unparseable', 'DuckDuckGo returned a page this search could not read. Its layout may have changed.');
  }
  const results: DdgResult[] = [];
  titles.forEach((match, i) => {
    const url = targetUrl(match[1]!);
    const title = clean(match[2]!);
    if (!url || !title) return;
    results.push({ title, url, snippet: snippets[i] ? clean(snippets[i]![1]!) : '' });
  });
  return results;
}

export interface DdgOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  maxResults?: number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One search at a time, at most one request every 2 seconds, and 15 minutes of cache per query. */
export async function duckDuckGoSearch(query: string, opts: DdgOptions = {}): Promise<DdgResult[]> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? wait;
  const key = query.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && now() - hit.at < DDG_CACHE_MS) return hit.results.slice(0, opts.maxResults ?? 10);

  const run = queue.then(async () => {
    const again = cache.get(key);
    if (again && now() - again.at < DDG_CACHE_MS) return again.results;
    const gap = lastRequestAt + DDG_MIN_GAP_MS - now();
    if (gap > 0) await sleep(gap);
    lastRequestAt = now();
    const fetchImpl = opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await fetchImpl(`${ENDPOINT}?${new URLSearchParams({ q: query.slice(0, 500) })}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        signal: opts.signal,
      });
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') throw err;
      throw new DuckDuckGoError('network', 'DuckDuckGo could not be reached.');
    }
    // 202 comes with its "prove you are a person" page. That is a no, and is left at that.
    if (res.status === 202) throw new DuckDuckGoError('challenge', 'DuckDuckGo wants proof that a person is searching, so it cannot be used right now. Your own keys and FreeRouter still work.', 202);
    if (res.status !== 200) throw new DuckDuckGoError('http', `DuckDuckGo answered HTTP ${res.status}.`, res.status);
    const results = parseDuckDuckGoHtml(await res.text());
    cache.set(key, { at: now(), results });
    return results;
  });
  queue = run.catch(() => undefined);
  return (await run).slice(0, opts.maxResults ?? 10);
}
