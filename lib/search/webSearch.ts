import { extractUrl, freeRouterConfigured, webSearch as freeRouterSearch, type SearchModel, type SearchResult } from '@/lib/agent/freerouter/client';
import { isAbort, withKeyRotation } from '@/lib/agent/providers/keyPool';
import { cacheKey, getCached, putCached, resetSearchCache, ttlFor } from './cache';
import { duckDuckGoSearch, DuckDuckGoError } from './duckduckgo';
import { mergeRuns, type MergedResult } from './merge';
import { notesFor, OWN_CAPABILITIES, scrub, searchOwn, type OwnSearchRequest } from './providers';
import { checkSearxngAddress, managedAddress, managedStatus, searxngSearch, SearxngError } from './searxng';
import { ownSearchPool, OWN_SEARCH_PROVIDERS, readDuckDuckGoEnabled, readSearxngSettings, type OwnSearchProvider } from './store';

/**
 * One web search. The sources that need a key are asked in turn (all of them when `wide`), with SearXNG and DuckDuckGo
 * beside them when they are on, three at a time. A source that fails or is slow is named and left out, and the rest still
 * answer. Results are merged by reciprocal rank (see merge.ts). A search pinned to one provider asks that provider only.
 */

/** Results that arrive after this are left out and named. */
const SOURCE_BUDGET_MS = 30_000;
/** Once one source has answered, the others get this much longer, so a dead one never holds up a search. */
const GRACE_MS = 3_500;
/** How long one source has when another can take its place. */
const TURN_MS = 8_000;
const MAX_AT_ONCE = 3;
const DDG_COOLDOWN_MS = 30 * 60_000;

export interface WebSearchRequest {
  query: string;
  /** Pins one provider. Without it, every source that is set up is asked. */
  provider?: OwnSearchProvider;
  numResults: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** Ask every source with a key at once, for research. Otherwise one of them, in turn, so a search does not use up several quotas. */
  wide?: boolean;
  /** YYYY-MM-DD. */
  startDate?: string;
  contents?: 'highlights' | 'text' | 'none';
  /** Read the top N pages (0-5) with FreeRouter's reader. */
  readTop: number;
  readMaxChars: number;
}

export interface WebSearchOutcome {
  results: MergedResult[];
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

type Hit = SearchResult & { sources?: string[] };
interface SourceRun {
  label: string;
  backend: string;
  hits: Hit[];
  notes: string[];
}
interface Source {
  label: string;
  /** Asked for the same request, so its cache key is stable. */
  id: string;
  run: (signal: AbortSignal) => Promise<SourceRun>;
  /** Set for FreeRouter, so a sole failing FreeRouter keeps its own error. */
  isFreeRouter?: boolean;
}

/** DuckDuckGo is not asked again for a while after a bot check or no answer. The check itself is still a stop. */
const ddgCooldown = { until: 0 };
export function resetSearchState(): void {
  resetSearchCache();
  ddgCooldown.until = 0;
}

async function ddgSearch(query: string, opts: { signal?: AbortSignal; maxResults?: number }) {
  try {
    return await duckDuckGoSearch(query, opts);
  } catch (err) {
    if (err instanceof DuckDuckGoError && (err.code === 'challenge' || err.code === 'network') && !opts.signal?.aborted) ddgCooldown.until = Date.now() + DDG_COOLDOWN_MS;
    throw err;
  }
}

/** Looks in the cache first. Only results from a source are cached, never the page reads done afterwards. */
async function cachedRun(id: string, req: WebSearchRequest, fetchRun: () => Promise<SourceRun>): Promise<SourceRun> {
  const key = cacheKey({ id, query: req.query, numResults: req.numResults, startDate: req.startDate, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains, contents: req.contents ?? 'highlights', readTop: req.readTop, readMaxChars: req.readMaxChars });
  const hit = await getCached<SourceRun>(key);
  if (hit) return hit;
  const run = await fetchRun();
  await putCached(key, run, ttlFor(req.startDate)).catch(() => undefined);
  return run;
}

export async function searchWeb(req: WebSearchRequest, opts: { signal?: AbortSignal } = {}): Promise<WebSearchOutcome> {
  const contents = req.contents ?? 'highlights';
  const own: OwnSearchRequest = { query: req.query, numResults: req.numResults, startDate: req.startDate, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains, contents };
  const attempts: string[] = [];
  const notes: string[] = [];
  const order: readonly OwnSearchProvider[] = req.provider ? [req.provider] : OWN_SEARCH_PROVIDERS;
  const sources: Source[] = [];
  const keyed: Source[] = [];

  for (const provider of order) {
    const label = OWN_CAPABILITIES[provider].label;
    const pool = await ownSearchPool(provider);
    if (!pool.size) {
      if (req.provider) attempts.push(`${label}: no key.`);
      continue;
    }
    keyed.push({
      id: `own:${provider}`,
      label,
      run: (signal) =>
        cachedRun(`own:${provider}`, req, async () => {
          const hits = await withKeyRotation(pool, async (key) => {
            try {
              return await searchOwn(provider, key, own, signal);
            } catch (err) {
              // Rewrap without the key, keeping the status so rotation still reacts to it.
              const raw = err instanceof Error ? err.message : String(err);
              throw Object.assign(new Error(scrub(raw, key)), { status: (err as { status?: number }).status });
            }
          }, { signal });
          return {
            label,
            backend: `${label} (your key)`,
            hits: hits.map((h, index) => ({ index, title: h.title, url: h.url, published_date: h.publishedDate, highlights: h.snippet, text: h.text })),
            notes: notesFor(provider, own),
          };
        }),
    });
  }

  let backup: Source | undefined;
  if (freeRouterConfigured() && req.provider !== 'brave') {
    const model = req.provider ? (`${req.provider}/search` as SearchModel) : undefined;
    backup = {
      id: 'freerouter',
      label: 'FreeRouter',
      isFreeRouter: true,
      run: (signal) =>
        cachedRun(`freerouter:${model ?? 'auto'}`, req, async () => {
          const res = await freeRouterSearch(
            { query: req.query, model, numResults: req.numResults, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains, startPublishedDate: req.startDate, contents },
            { signal },
          );
          return { label: 'FreeRouter', backend: `FreeRouter (${res.model})`, hits: res.data, notes: notesFor('freerouter', own) };
        }),
    };
  } else if (req.provider === 'brave') {
    attempts.push('FreeRouter has no Brave route.');
  }

  // FreeRouter searches the same indexes, so it stands in for the person's own keys and is not asked beside them.
  const withBackup = (list: Source[]) => [...list, ...(backup ? [backup] : [])];
  if (req.wide && keyed.length > 1) sources.push(inTurn(withBackup(keyed.slice(0, 1)), attempts), ...keyed.slice(1));
  else if (keyed.length || backup) sources.push(inTurn(withBackup(keyed), attempts));

  if (!req.provider) {
    const settings = await readSearxngSettings();
    if (settings.address || settings.enabled) {
      sources.push({
        id: 'searxng',
        label: 'SearXNG',
        run: (signal) =>
          cachedRun('searxng', req, async () => {
            const base = settings.address ? checkSearxngAddress(settings.address) : managedAddress();
            const found = await searxngSearch(base, { query: req.query, numResults: req.numResults, startDate: req.startDate, includeDomains: req.includeDomains, excludeDomains: req.excludeDomains }, { signal });
            return { label: 'SearXNG', backend: 'SearXNG', hits: found.results, notes: found.notes };
          }),
      });
    }

    if (await readDuckDuckGoEnabled()) {
      if (Date.now() < ddgCooldown.until) {
        notes.push('DuckDuckGo: did not answer lately, left out for now.');
      } else {
        sources.push({
          id: 'duckduckgo',
          label: 'DuckDuckGo',
          run: (signal) =>
            cachedRun('duckduckgo', req, async () => {
              const found = await ddgSearch(req.query, { signal, maxResults: req.numResults });
              return {
                label: 'DuckDuckGo',
                backend: 'DuckDuckGo (experimental, unofficial)',
                hits: found.map((r, index) => ({ index, title: r.title, url: r.url, published_date: null, highlights: r.snippet || null, text: null })),
                notes: notesFor('duckduckgo', own),
              };
            }),
        });
      }
    }
  }

  const outcome = await askSources(sources, opts.signal);
  if (opts.signal?.aborted) throw Object.assign(new Error('The search was cancelled.'), { name: 'AbortError' });

  const runs: SourceRun[] = [];
  outcome.sources.forEach((source, i) => {
    const got = outcome.done.get(i);
    if (!got) {
      notes.push(`${source.label}: too slow, left out.`);
      // Not asked again for a while: it would only cost each search the wait.
      if (source.id === 'duckduckgo') ddgCooldown.until = Date.now() + DDG_COOLDOWN_MS;
      return;
    }
    if (got.ok) {
      runs.push(got.run);
      for (const n of got.run.notes) if (!notes.includes(n)) notes.push(n);
    } else {
      attempts.push(`${source.label}: ${describe(got.error)}.`);
    }
  });

  if (!runs.length) {
    // With FreeRouter the only source, its own error stands, as it always has.
    const failed = outcome.sources.length === 1 ? outcome.done.get(0) : undefined;
    if (outcome.sources[0]?.isFreeRouter && failed && !failed.ok) throw failed.error;
    throw new SearchUnavailableError(attempts);
  }

  const results = mergeRuns(
    runs.map((r) => ({ label: r.label, hits: r.hits })),
    { numResults: req.numResults, includeDomains: req.includeDomains, query: req.query },
  );
  await readPages(results, req, notes, opts.signal);
  return { results, backend: runs.map((r) => r.backend).join(' + '), notes, attempts };
}

/** One source made of several: the next is asked only when the one before failed or found nothing. */
function inTurn(list: Source[], attempts: string[]): Source {
  if (list.length === 1) return list[0]!;
  return {
    id: list.map((source) => source.id).join('>'),
    label: list.at(-1)!.label,
    run: async (signal) => {
      let empty: SourceRun | undefined;
      for (const [i, source] of list.entries()) {
        try {
          const last = i === list.length - 1;
          const turn = last ? signal : AbortSignal.any([signal, AbortSignal.timeout(TURN_MS)]);
          const run = await Promise.race([source.run(turn), new Promise<never>((_, reject) => turn.addEventListener('abort', () => reject(new Error('too slow')), { once: true }))]);
          if (run.hits.length) return run;
          empty ??= run;
        } catch (error) {
          if (signal.aborted || (i === list.length - 1 && !empty)) throw error;
          attempts.push(`${source.label}: ${describe(error)}.`);
        }
      }
      return empty!;
    },
  };
}

type Done = { ok: true; run: SourceRun } | { ok: false; error: unknown };
interface Asked {
  sources: Source[];
  done: Map<number, Done>;
}

/** Asks up to MAX_AT_ONCE sources at a time. Whatever has not answered by the budget is absent from `done`. */
async function askSources(sources: Source[], signal?: AbortSignal): Promise<Asked> {
  const done = new Map<number, Done>();
  if (!sources.length) return { sources, done };
  const deadline = new AbortController();
  let timer = setTimeout(() => deadline.abort(), SOURCE_BUDGET_MS);
  let answered = false;
  const stop = () => deadline.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const cutoff = new Promise<void>((resolve) => deadline.signal.addEventListener('abort', () => resolve(), { once: true }));

  let next = 0;
  const worker = async () => {
    while (next < sources.length && !deadline.signal.aborted) {
      const i = next++;
      try {
        const run = await sources[i]!.run(deadline.signal);
        if (deadline.signal.aborted) continue;
        done.set(i, { ok: true, run });
        if (!answered && run.hits.length) {
          answered = true;
          clearTimeout(timer);
          timer = setTimeout(() => deadline.abort(), GRACE_MS);
        }
      } catch (error) {
        if (!deadline.signal.aborted) done.set(i, { ok: false, error });
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: Math.min(MAX_AT_ONCE, sources.length) }, worker)), cutoff]);
  clearTimeout(timer);
  signal?.removeEventListener('abort', stop);
  return { sources, done: new Map(done) };
}

/** Page reads run through FreeRouter's reader, so they need FreeRouter even when the search came from an own key. */
async function readPages(results: MergedResult[], req: WebSearchRequest, notes: string[], signal?: AbortSignal): Promise<void> {
  const top = results.slice(0, req.readTop).filter((r) => !r.page && !r.page_error);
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

/**
 * Several queries, one merged list. Queries run two at a time; each one is an ordinary search, so every source rule
 * applies. A query that fails is named in `perQuery` and the rest still merge.
 */
export interface ManyQueriesOutcome {
  results: MergedResult[];
  perQuery: Array<{ query: string; count: number; error?: string }>;
  backend: string;
  notes: string[];
  attempts: string[];
}

export async function searchWebMany(queries: string[], req: Omit<WebSearchRequest, 'query'>, opts: { signal?: AbortSignal } = {}): Promise<ManyQueriesOutcome> {
  const unique = [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, 10);
  if (!unique.length) throw new Error('Give at least one search query.');
  // Kept in the order the queries were given, whichever finishes first.
  const outcomes: Array<{ query: string; outcome?: WebSearchOutcome; error?: unknown }> = unique.map((query) => ({ query }));
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const i = next++;
      const query = unique[i]!;
      try {
        outcomes[i] = { query, outcome: await searchWeb({ ...req, query }, opts) };
      } catch (error) {
        if (isAbort(error)) throw error;
        outcomes[i] = { query, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, unique.length) }, worker));
  const ok = outcomes.filter((o): o is { query: string; outcome: WebSearchOutcome } => Boolean(o.outcome));
  if (!ok.length) throw outcomes[0]!.error;

  const merged = mergeRuns(
    ok.map((o) => ({ label: o.query, hits: o.outcome.results })),
    { numResults: req.numResults, includeDomains: req.includeDomains, query: unique.join(' ') },
  );
  const unionOf = (pick: (o: WebSearchOutcome) => string[]) => [...new Set(ok.flatMap((o) => pick(o.outcome)))];
  return {
    results: merged,
    perQuery: outcomes.map((o) => ({ query: o.query, count: o.outcome?.results.length ?? 0, error: o.error ? describe(o.error) : undefined })),
    backend: unionOf((o) => [o.backend]).join(' + '),
    notes: unionOf((o) => o.notes),
    attempts: outcomes.flatMap((o) => (o.error ? [describe(o.error)] : [])).concat(unionOf((o) => o.attempts)),
  };
}

export type SearchTestTarget = OwnSearchProvider | 'duckduckgo' | 'searxng';

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
/** Result counts in words, for the Test button: "three results", "one result", "no results". */
export function countInWords(n: number): string {
  if (n === 1) return 'one result';
  if (n <= 20) return `${WORDS[n]} results`;
  return `${n} results`;
}
export function timeInWords(ms: number): string {
  if (ms < 1000) return 'under a second';
  const s = Math.round(ms / 1000);
  return s === 1 ? 'one second' : `${s} seconds`;
}

/**
 * One real search through a single source, for the Test button in Settings. Only that source is used, and no other
 * backend is tried, so a failing key or address shows as failing.
 */
export async function testSearchProvider(target: SearchTestTarget): Promise<string> {
  const started = Date.now();
  const say = (label: string, count: number) => `${label} answered in ${timeInWords(Date.now() - started)} with ${countInWords(count)}.`;

  if (target === 'duckduckgo') {
    if (!(await readDuckDuckGoEnabled())) throw new Error('Switch DuckDuckGo on first.');
    const found = await ddgSearch('example domain', { maxResults: 1 });
    return say('DuckDuckGo', found.length);
  }
  if (target === 'searxng') {
    const settings = await readSearxngSettings();
    const base = settings.address ? checkSearxngAddress(settings.address) : (await managedStatus()).state === 'running' ? managedAddress() : null;
    if (!base) throw new Error('SearXNG is not running. Start it here, or type an address first.');
    const found = await searxngSearch(base, { query: 'example domain', numResults: 3 });
    return say('SearXNG', found.results.length);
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
  return say(label, hits.length);
}
