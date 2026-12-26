import { extractUrl, freeRouterConfigured, webSearch as freeRouterSearch, type SearchModel, type SearchResult } from '@/lib/agent/freerouter/client';
import { isAbort, withKeyRotation } from '@/lib/agent/providers/keyPool';
import { duckDuckGoSearch } from './duckduckgo';
import { notesFor, OWN_CAPABILITIES, scrub, searchOwn, type OwnSearchRequest } from './providers';
import { ownSearchPool, OWN_SEARCH_PROVIDERS, readDuckDuckGoEnabled, type OwnSearchProvider } from './store';

/**
 * One web search, tried in order: the person's own keys (each provider with a key, in turn), then FreeRouter, then
 * DuckDuckGo if it is switched on. A provider with no key is skipped. The outcome says which backend answered, what
 * each failed attempt said, and which options could not be honoured.
 */

export interface WebSearchRequest {
  query: string;
  /** Pins one provider. Without it, the chain above runs. */
  provider?: OwnSearchProvider;
  numResults: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** YYYY-MM-DD. */
  startDate?: string;
  contents?: 'highlights' | 'text' | 'none';
  /** Read the top N pages (0-5) with FreeRouter's reader. */
  readTop: number;
  readMaxChars: number;
}

export interface WebSearchOutcome {
  results: SearchResult[];
  backend: string;
  notes: string[];
  attempts: string[];
}

export class SearchUnavailableError extends Error {
  attempts: string[];
  constructor(attempts: string[]) {
    super(attempts.length ? `No search provider answered. ${attempts.join(' ')}` : 'No search provider is set up.');
    this.name = 'SearchUnavailableError';
    this.attempts = attempts;
  }
}

/** A short reason for the attempts list, e.g. "HTTP 401: invalid key". */
const describe = (err: unknown) => {
  const status = (err as { status?: number }).status;
  const message = err instanceof Error ? err.message : String(err);
  if (!status) return message;
  const rest = message.replace(new RegExp(`^${status}\\b`), '').replace(/^[\s:]+/, '').trim();
  return rest ? `HTTP ${status}: ${rest}` : `HTTP ${status}`;
};

export async function searchWeb(req: WebSearchRequest, opts: { signal?: AbortSignal } = {}): Promise<WebSearchOutcome> {
  const contents = req.contents ?? 'highlights';
  const own: OwnSearchRequest = { query: req.query, numResults: req.numResults, startDate: req.startDate, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains, contents };
  const attempts: string[] = [];
  const notes: string[] = [];
  const order: readonly OwnSearchProvider[] = req.provider ? [req.provider] : OWN_SEARCH_PROVIDERS;

  for (const provider of order) {
    const label = OWN_CAPABILITIES[provider].label;
    const pool = await ownSearchPool(provider);
    if (!pool.size) {
      if (req.provider) attempts.push(`${label}: no key.`);
      continue;
    }
    try {
      const hits = await withKeyRotation(pool, async (key) => {
        try {
          return await searchOwn(provider, key, own, opts.signal);
        } catch (err) {
          // Rewrap without the key, keeping the status so rotation still reacts to it.
          const raw = err instanceof Error ? err.message : String(err);
          throw Object.assign(new Error(scrub(raw, key)), { status: (err as { status?: number }).status });
        }
      }, { signal: opts.signal });
      const results: SearchResult[] = hits.map((h, index) => ({ index, title: h.title, url: h.url, published_date: h.publishedDate, highlights: h.snippet, text: h.text }));
      notes.push(...notesFor(provider, own));
      await readPages(results, req, notes, opts.signal);
      return { results, backend: `${label} (your key)`, notes, attempts };
    } catch (err) {
      if (isAbort(err)) throw err;
      attempts.push(`${label}: ${describe(err)}.`);
    }
  }

  let freeRouterError: unknown;
  let freeRouterTried = false;
  if (freeRouterConfigured() && req.provider !== 'brave') {
    freeRouterTried = true;
    const model = req.provider ? (`${req.provider}/search` as SearchModel) : undefined;
    try {
      const res = await freeRouterSearch(
        { query: req.query, model, numResults: req.numResults, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains, startPublishedDate: req.startDate, contents, readResults: req.readTop, readMaxChars: req.readMaxChars },
        { signal: opts.signal },
      );
      notes.push(...notesFor('freerouter', own));
      return { results: res.data, backend: `FreeRouter (${res.model})`, notes, attempts };
    } catch (err) {
      if (isAbort(err)) throw err;
      freeRouterError = err;
      attempts.push(`FreeRouter: ${describe(err)}.`);
    }
  } else if (req.provider === 'brave') {
    attempts.push('FreeRouter has no Brave route.');
  }

  const duckDuckGo = !req.provider && (await readDuckDuckGoEnabled());
  if (duckDuckGo) {
    try {
      const found = await duckDuckGoSearch(req.query, { signal: opts.signal, maxResults: req.numResults });
      const results: SearchResult[] = found.map((r, index) => ({ index, title: r.title, url: r.url, published_date: null, highlights: r.snippet || null, text: null }));
      notes.push(...notesFor('duckduckgo', own));
      await readPages(results, req, notes, opts.signal);
      return { results, backend: 'DuckDuckGo (experimental, unofficial)', notes, attempts };
    } catch (err) {
      if (isAbort(err)) throw err;
      attempts.push(`DuckDuckGo (experimental): ${describe(err)}.`);
    }
  }

  // With FreeRouter the only backend, its own error stands, as it always has.
  if (freeRouterTried && freeRouterError && !duckDuckGo && attempts.length === 1) throw freeRouterError;
  throw new SearchUnavailableError(attempts);
}

/** Page reads run through FreeRouter's reader, so they need FreeRouter even when the search came from an own key. */
async function readPages(results: SearchResult[], req: WebSearchRequest, notes: string[], signal?: AbortSignal): Promise<void> {
  const top = results.slice(0, req.readTop);
  if (!top.length) return;
  if (!freeRouterConfigured()) {
    notes.push('Pages were not read: reading needs FreeRouter.');
    return;
  }
  const settled = await Promise.allSettled(top.map((r) => extractUrl(r.url, { signal })));
  settled.forEach((outcome, i) => {
    const row = top[i]!;
    if (outcome.status === 'fulfilled') {
      const page = outcome.value;
      row.page = { final_url: page.final_url, title: page.title, content: page.content.slice(0, req.readMaxChars), truncated: page.content.length > req.readMaxChars, source: 'reader', warning: page.warning };
    } else {
      row.page_error = { code: 'read_failed', message: describe(outcome.reason) };
    }
  });
}

export type SearchTestTarget = OwnSearchProvider | 'duckduckgo';

/**
 * One real search through a single provider, for the Test button in Settings. Only that provider's key is used, and no
 * other backend is tried, so a failing key shows as failing.
 */
export async function testSearchProvider(target: SearchTestTarget): Promise<string> {
  if (target === 'duckduckgo') {
    if (!(await readDuckDuckGoEnabled())) throw new Error('Switch DuckDuckGo on first.');
    const found = await duckDuckGoSearch('example domain', { maxResults: 1 });
    return `DuckDuckGo answered with ${found.length} result${found.length === 1 ? '' : 's'}.`;
  }
  const label = OWN_CAPABILITIES[target].label;
  const pool = await ownSearchPool(target);
  if (!pool.size) throw new Error(`No ${label} key. Add one here, or set ${target.toUpperCase()}_API_KEY in .env.local.`);
  const hits = await withKeyRotation(pool, async (key) => {
    try {
      return await searchOwn(target, key, { query: 'example domain', numResults: 1, contents: 'highlights' });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      throw Object.assign(new Error(scrub(raw, key)), { status: (err as { status?: number }).status });
    }
  });
  return `${label} answered with ${hits.length} result${hits.length === 1 ? '' : 's'}.`;
}
