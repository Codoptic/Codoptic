import { chatTurnWithToolsStream, type ProviderSession } from '@/lib/agent/providers';
import { extractUrl, freeRouterConfigured } from '@/lib/agent/freerouter/client';
import { searchWeb } from '@/lib/search/webSearch';
import { readPlainPage, PageBlocked } from './pageReader';
import { assertPublicUrl } from './publicUrl';
import { isAbort, isoDay } from './text';
import type { PageRead, SearchHit } from './book';

/** Each model step has a label. Tests use the label to answer with canned replies. */
export type ModelLabel = 'plan' | 'choose' | 'notes' | 'gaps' | 'write' | 'judge' | 'repair' | 'compare';

/** One model call: a system instruction and a user message, and the reply text. */
export type ModelFn = (label: ModelLabel, system: string, user: string, signal?: AbortSignal) => Promise<string>;

export interface ResearchDeps {
  model: ModelFn;
  search: (query: string, signal?: AbortSignal) => Promise<SearchHit[]>;
  read: (url: string, signal?: AbortSignal) => Promise<PageRead>;
}

/** Steps that only pick or copy out what a page says: hidden thinking adds minutes and changes nothing. */
const QUICK: ReadonlySet<ModelLabel> = new Set(['choose', 'notes']);

/** The run's own model, through the same provider path the agent uses: keys in turn, a stalled model replaced, retries. */
export function modelFromSession(session: ProviderSession): ModelFn {
  return async (label, system, user, signal) => {
    let text = '';
    for await (const event of chatTurnWithToolsStream(
      session,
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      [],
      { signal, toolChoice: 'none', usage: { kind: 'research', agent: 'codoptic' }, ...(QUICK.has(label) ? { thinking: 'off' as const } : {}) },
    )) {
      if (event.type === 'final') text = event.turn.text;
    }
    if (!text.trim()) throw new Error('The model sent an empty reply.');
    return text;
  };
}

/** Search and page reads through the same paths as web_search and fetch_url. */
export function liveSearchAndRead(): Pick<ResearchDeps, 'search' | 'read'> {
  return {
    search: async (query, signal) => {
      const outcome = await searchWeb({ query, wide: true, numResults: 8, readTop: 0, readMaxChars: 1000, contents: 'highlights' }, { signal });
      return outcome.results.map((r) => ({
        url: r.url,
        title: r.title ?? r.url,
        date: isoDay(r.published_date),
        snippet: Array.isArray(r.highlights) ? r.highlights.join(' … ') : (r.highlights ?? r.text ?? '').toString(),
      }));
    },
    read: async (url, signal) => {
      assertPublicUrl(url);
      // The plain reader goes first. A site that refuses it is not read another way; FreeRouter's extract is only a fallback for other failures.
      try {
        return await readPlainPage(url, signal);
      } catch (err) {
        if (isAbort(err) || err instanceof PageBlocked || !freeRouterConfigured()) throw err;
      }
      const page = await extractUrl(url, { signal });
      return { title: page.title, text: page.content, date: isoDay(page.published_time) };
    },
  };
}

