/**
 * Matching for the command palette. Every word typed must match, in order, against the title or the
 * keywords. A run of letters in one piece, or letters starting a word, rank higher than letters spread out.
 */

/** Score of one word against a text, or null when the letters do not appear in order. */
export function fuzzyScore(word: string, text: string): number | null {
  const needle = word.toLowerCase();
  const haystack = text.toLowerCase();
  if (!needle) return 0;
  const at = haystack.indexOf(needle);
  if (at >= 0) {
    const wordStart = at === 0 || /[\s\-_./:]/.test(haystack[at - 1] ?? '');
    return 100 + (wordStart ? 20 : 0) - Math.min(at, 50) - Math.min(haystack.length, 200) / 20;
  }
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const letter of needle) {
    const found = haystack.indexOf(letter, from);
    if (found < 0) return null;
    score += found === previous + 1 ? 4 : 1;
    if (found === 0 || /[\s\-_./:]/.test(haystack[found - 1] ?? '')) score += 3;
    previous = found;
    from = found + 1;
  }
  return score - Math.min(haystack.length, 200) / 20;
}

export interface Matchable {
  title: string;
  keywords?: readonly string[];
}

/** Score of a whole query against one item, or null when any word does not match. Keywords count for less than the title. */
export function matchScore(query: string, item: Matchable): number | null {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const keywordText = (item.keywords ?? []).join(' ');
  let total = 0;
  for (const word of words) {
    const onTitle = fuzzyScore(word, item.title);
    const onKeywords = keywordText ? fuzzyScore(word, keywordText) : null;
    const best = Math.max(onTitle ?? Number.NEGATIVE_INFINITY, onKeywords === null ? Number.NEGATIVE_INFINITY : onKeywords * 0.6);
    if (!Number.isFinite(best)) return null;
    total += best;
  }
  return total;
}

/**
 * Filter and order items. With no query the recent ones come first, in the order they were used, then the rest in
 * their given order. With a query the best match wins and recency breaks ties.
 */
export function rankItems<T extends Matchable & { id: string }>(items: readonly T[], query: string, recentIds: readonly string[]): T[] {
  const recentRank = new Map(recentIds.map((id, index) => [id, index]));
  const recency = (id: string) => recentRank.get(id) ?? Number.POSITIVE_INFINITY;
  if (!query.trim()) {
    return items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => recency(a.item.id) - recency(b.item.id) || a.index - b.index)
      .map(({ item }) => item);
  }
  const scored: Array<{ item: T; score: number; index: number }> = [];
  items.forEach((item, index) => {
    const score = matchScore(query, item);
    if (score !== null) scored.push({ item, score, index });
  });
  return scored
    .sort((a, b) => b.score - a.score || recency(a.item.id) - recency(b.item.id) || a.index - b.index)
    .map(({ item }) => item);
}
