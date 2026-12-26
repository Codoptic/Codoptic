import { makeRetryError } from '@/lib/agent/providers/retry';
import type { OwnSearchProvider } from './store';

/**
 * Direct calls to each search provider's official API with the person's own key. Request shapes follow the providers'
 * current docs: Exa POST api.exa.ai/search (x-api-key), Tavily POST api.tavily.com/search (Bearer), Brave GET
 * api.search.brave.com/res/v1/web/search (X-Subscription-Token), Firecrawl POST api.firecrawl.dev/v2/search (Bearer).
 * A filter a provider's docs do not confirm is not sent; the caller is told through `notesFor`.
 */

export interface OwnSearchRequest {
  query: string;
  numResults: number;
  /** YYYY-MM-DD: only results published on or after this day. */
  startDate?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  contents: 'highlights' | 'text' | 'none';
}

export interface NormalisedHit {
  title: string | null;
  url: string;
  publishedDate: string | null;
  snippet: string | null;
  text: string | null;
}

interface Capabilities {
  label: string;
  includeDomains: boolean;
  excludeDomains: boolean;
  startDate: boolean;
  /** Full page text can be asked for. Other snippets are always returned. */
  text: boolean;
}

export const OWN_CAPABILITIES: Record<OwnSearchProvider, Capabilities> = {
  exa: { label: 'Exa', includeDomains: true, excludeDomains: true, startDate: true, text: true },
  tavily: { label: 'Tavily', includeDomains: true, excludeDomains: true, startDate: true, text: true },
  brave: { label: 'Brave', includeDomains: false, excludeDomains: false, startDate: true, text: false },
  firecrawl: { label: 'Firecrawl', includeDomains: false, excludeDomains: false, startDate: true, text: false },
};

/** Plain sentences for each option a provider cannot honour. Empty when every option was applied. */
export function notesFor(provider: OwnSearchProvider | 'freerouter' | 'duckduckgo', req: Pick<OwnSearchRequest, 'includeDomains' | 'excludeDomains' | 'startDate' | 'contents'>): string[] {
  const notes: string[] = [];
  if (provider === 'duckduckgo') {
    if (req.startDate) notes.push('DuckDuckGo: start date was not applied.');
    if (req.includeDomains?.length) notes.push('DuckDuckGo: includeDomains was not applied.');
    if (req.excludeDomains?.length) notes.push('DuckDuckGo: excludeDomains was not applied.');
    if (req.contents === 'text') notes.push('DuckDuckGo: page text is not returned; snippets only.');
    return notes;
  }
  if (provider === 'freerouter') {
    if (req.includeDomains?.length && req.excludeDomains?.length) notes.push('FreeRouter: excludeDomains was not applied because includeDomains is set (FreeRouter takes one).');
    return notes;
  }
  const cap = OWN_CAPABILITIES[provider];
  if (req.includeDomains?.length && !cap.includeDomains) notes.push(`${cap.label}: includeDomains was not applied.`);
  if (req.excludeDomains?.length && !cap.excludeDomains) notes.push(`${cap.label}: excludeDomains was not applied.`);
  if (req.startDate && !cap.startDate) notes.push(`${cap.label}: start date was not applied.`);
  if (req.contents === 'text' && !cap.text) notes.push(`${cap.label}: page text is not returned; snippets only.`);
  if (req.contents === 'none' && provider !== 'exa') notes.push(`${cap.label}: snippets are returned even when contents is none.`);
  return notes;
}

const TIMEOUT_MS = 30_000;

async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw await makeRetryError(res);
  return res.json();
}

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const today = () => new Date().toISOString().slice(0, 10);
const usDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
};

/** Calls one provider with one key. Throws with `status` on HTTP errors so key rotation can react. */
export async function searchOwn(provider: OwnSearchProvider, key: string, req: OwnSearchRequest, signal?: AbortSignal): Promise<NormalisedHit[]> {
  const query = req.query.slice(0, provider === 'firecrawl' ? 500 : 2000);
  if (provider === 'exa') {
    const body: Record<string, unknown> = { query, numResults: req.numResults };
    if (req.includeDomains?.length) body.includeDomains = req.includeDomains;
    if (req.excludeDomains?.length) body.excludeDomains = req.excludeDomains;
    if (req.startDate) body.startPublishedDate = `${req.startDate}T00:00:00.000Z`;
    if (req.contents === 'text') body.contents = { text: true };
    else if (req.contents === 'highlights') body.contents = { highlights: true };
    const data = (await send('https://api.exa.ai/search', { method: 'POST', headers: { ...JSON_HEADERS, 'x-api-key': key }, body: JSON.stringify(body) }, signal)) as {
      results?: Array<{ title?: unknown; url?: unknown; publishedDate?: unknown; highlights?: unknown; text?: unknown }>;
    };
    return (data.results ?? []).flatMap((r) => {
      const url = str(r.url);
      if (!url) return [];
      const highlights = Array.isArray(r.highlights) ? r.highlights.filter((h): h is string => typeof h === 'string').join(' … ') : null;
      return [{ title: str(r.title), url, publishedDate: str(r.publishedDate), snippet: highlights || null, text: str(r.text) }];
    });
  }
  if (provider === 'tavily') {
    const body: Record<string, unknown> = { query, max_results: req.numResults, search_depth: 'basic' };
    if (req.includeDomains?.length) body.include_domains = req.includeDomains;
    if (req.excludeDomains?.length) body.exclude_domains = req.excludeDomains;
    if (req.startDate) body.start_date = req.startDate;
    if (req.contents === 'text') body.include_raw_content = 'text';
    const data = (await send('https://api.tavily.com/search', { method: 'POST', headers: { ...JSON_HEADERS, Authorization: `Bearer ${key}` }, body: JSON.stringify(body) }, signal)) as {
      results?: Array<{ title?: unknown; url?: unknown; content?: unknown; raw_content?: unknown; published_date?: unknown }>;
    };
    return (data.results ?? []).flatMap((r) => {
      const url = str(r.url);
      return url ? [{ title: str(r.title), url, publishedDate: str(r.published_date), snippet: str(r.content), text: str(r.raw_content) }] : [];
    });
  }
  if (provider === 'brave') {
    const params = new URLSearchParams({ q: query, count: String(Math.min(req.numResults, 20)), text_decorations: 'false' });
    if (req.startDate) params.set('freshness', `${req.startDate}to${today()}`);
    const data = (await send(`https://api.search.brave.com/res/v1/web/search?${params}`, { headers: { Accept: 'application/json', 'X-Subscription-Token': key } }, signal)) as {
      web?: { results?: Array<{ title?: unknown; url?: unknown; description?: unknown; extra_snippets?: unknown }> };
    };
    return (data.web?.results ?? []).flatMap((r) => {
      const url = str(r.url);
      if (!url) return [];
      const extra = Array.isArray(r.extra_snippets) ? r.extra_snippets.filter((s): s is string => typeof s === 'string') : [];
      const snippet = [str(r.description), ...extra].filter(Boolean).join(' … ');
      return [{ title: str(r.title), url, publishedDate: null, snippet: snippet || null, text: null }];
    });
  }
  // Firecrawl
  const body: Record<string, unknown> = { query, limit: req.numResults, sources: ['web'] };
  if (req.startDate) body.tbs = `cdr:1,cd_min:${usDate(req.startDate)}`;
  const data = (await send('https://api.firecrawl.dev/v2/search', { method: 'POST', headers: { ...JSON_HEADERS, Authorization: `Bearer ${key}` }, body: JSON.stringify(body) }, signal)) as {
    data?: { web?: Array<{ title?: unknown; url?: unknown; description?: unknown }> };
  };
  return (data.data?.web ?? []).flatMap((r) => {
    const url = str(r.url);
    return url ? [{ title: str(r.title), url, publishedDate: null, snippet: str(r.description), text: null }] : [];
  });
}

/** Removes the key from any message before it can reach a log, a tool result or the screen. */
export function scrub(message: string, key?: string): string {
  return key ? message.split(key).join('[key]') : message;
}
