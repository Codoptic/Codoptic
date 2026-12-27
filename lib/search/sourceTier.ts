/**
 * Plain source tier for a result address. Codoptic decides it, not the search engines: structure first (government,
 * education, docs pages, package registries), then a short list of well-known sites. It only breaks exact ties in
 * the merged order, and the model sees it as one of the words in TIER_WORDS.
 */

export type SourceTier = 'official' | 'named' | 'reference' | 'press_docs' | 'other' | 'low';

export const TIER_WORDS: Record<SourceTier, string> = {
  official: 'official and primary',
  named: 'site named after the subject',
  reference: 'reference or academic',
  press_docs: 'press or docs',
  other: 'other',
  low: 'low quality',
};

const TIER_RANK: Record<SourceTier, number> = { official: 0, named: 1, reference: 2, press_docs: 3, other: 4, low: 5 };

/** Sites that mostly repost or aggregate. Short on purpose. */
const LOW = ['pinterest.com', 'quora.com', 'facebook.com', 'instagram.com', 'tiktok.com'];
/** Package registries and encyclopedias. */
const REFERENCE = ['npmjs.com', 'pypi.org', 'crates.io', 'pkg.go.dev', 'rubygems.org', 'packagist.org', 'hub.docker.com', 'wikipedia.org', 'arxiv.org', 'doi.org'];
/** Established news outlets. */
const PRESS = ['bbc.com', 'bbc.co.uk', 'reuters.com', 'apnews.com', 'theguardian.com', 'abc.net.au'];

const GOV = /\.(gov|mil)(\.[a-z]{2})?$/;
const EDU = /\.(edu|ac)(\.[a-z]{2})?$/;

const onList = (host: string, list: readonly string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));

/** True when one word of the question is the site's own name: sqlite.org for "sqlite wal". Whole words only, so gitworktree.org is not taken for git's own site. */
function namedAfter(host: string, query: string): boolean {
  const name = host.split('.').at(-2) ?? '';
  return name.length >= 4 && query.toLowerCase().split(/\s+/).some((word) => word.replace(/[^a-z0-9]/g, '') === name.replace(/-/g, ''));
}

/** Returns the tier for a result address. An address that does not parse is "other". */
export function sourceTier(url: string, query = ''): SourceTier {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'other';
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (GOV.test(host)) return 'official';
  if (EDU.test(host)) return 'reference';
  if (onList(host, LOW)) return 'low';
  if (onList(host, REFERENCE)) return 'reference';
  if (onList(host, PRESS)) return 'press_docs';
  if (namedAfter(host, query)) return 'named';
  if (host.startsWith('docs.') || parsed.pathname.startsWith('/docs')) return 'press_docs';
  return 'other';
}

/** Orders tiers for tie-breaks: a lower number is listed first. */
export const tierRank = (tier: SourceTier) => TIER_RANK[tier];
