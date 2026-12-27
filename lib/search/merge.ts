import type { SearchResult } from '@/lib/agent/freerouter/client';
import { sourceTier, tierRank, TIER_WORDS, type SourceTier } from './sourceTier';

/**
 * Joins several ranked lists into one. Each list is scored by reciprocal rank, so a result that several sources
 * place high rises. Addresses that differ only by tracking parameters, www, trailing slash or fragment are one result.
 */

const RRF_K = 60;
const TOP = 10;
const PER_SITE = 2;
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_cid|mc_eid|yclid|igshid|ref|ref_src)$/i;

export interface MergedResult extends SearchResult {
  /** Which sources found it, e.g. "Exa", "SearXNG: google, bing". */
  sources: string[];
  tier: SourceTier;
  /** The tier as a word for the model, e.g. "official and primary". */
  tier_label: string;
}

export interface MergeRun {
  label: string;
  hits: Array<SearchResult & { sources?: string[] }>;
}

/** A stable key for one page. Scheme is not compared, so http and https copies of one page are one result. */
export function normaliseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '');
  const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  return `${host}${path}${query}`;
}

export const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return url;
  }
};

interface Acc {
  key: string;
  rep: SearchResult;
  score: number;
  sources: string[];
  firstSeen: number;
}

export function mergeRuns(runs: MergeRun[], opts: { numResults: number; includeDomains?: string[]; query?: string }): MergedResult[] {
  const byKey = new Map<string, Acc>();
  let seen = 0;
  for (const run of runs) {
    run.hits.forEach((hit, rank) => {
      const key = normaliseUrl(hit.url) ?? hit.url;
      const found = byKey.get(key) ?? { key, rep: hit, score: 0, sources: [], firstSeen: seen++ };
      found.score += 1 / (RRF_K + rank + 1);
      for (const s of hit.sources ?? [run.label]) if (!found.sources.includes(s)) found.sources.push(s);
      // Keep the first copy's wording, but take a title or snippet from a later copy that lacks one.
      if (!byKey.has(key)) byKey.set(key, found);
      if (!found.rep.title && hit.title) found.rep = { ...found.rep, title: hit.title };
      if (!found.rep.highlights && hit.highlights) found.rep = { ...found.rep, highlights: hit.highlights };
    });
  }

  const ranked = [...byKey.values()].map((a) => ({ ...a, tier: sourceTier(a.rep.url, opts.query) })).sort((a, b) => b.score - a.score || tierRank(a.tier) - tierRank(b.tier) || a.firstSeen - b.firstSeen);

  // The first ten take at most two per site, unless the person asked for particular sites. Everything else follows in rank
  // order; when there are too few other sites to fill ten, the overflow follows rather than the list being cut short.
  const capped = !(opts.includeDomains?.length);
  const first: typeof ranked = [];
  const perSite = new Map<string, number>();
  for (const item of ranked) {
    if (first.length >= TOP) break;
    const site = siteOf(item.rep.url);
    const count = perSite.get(site) ?? 0;
    if (capped && count >= PER_SITE) continue;
    first.push(item);
    perSite.set(site, count + 1);
  }
  const taken = new Set(first);
  const ordered = [...first, ...ranked.filter((item) => !taken.has(item))];

  return ordered.slice(0, opts.numResults).map((a, index) => ({
    ...a.rep,
    index,
    sources: a.sources,
    tier: a.tier,
    tier_label: TIER_WORDS[a.tier],
  }));
}
