/**
 * The number of pages (or slides, for a deck) the person asked for, read only from their own words: "4 pages", "four-page report", "a page".
 * Two different counts in the words give no answer, and so does no count at all.
 */

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const COUNT = { page: /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[- ]pages?\b/gi, slide: /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[- ]slides?\b/gi };
const A_PAGE = /\ba[- ](?:single[- ])?page\b/gi;

export function pagesAsked(words: string, unit: 'page' | 'slide' = 'page'): number | undefined {
  const found = new Set<number>();
  for (const match of words.matchAll(COUNT[unit])) {
    const word = match[1]!.toLowerCase();
    const n = /^\d+$/.test(word) ? Number(word) : WORDS[word];
    if (n !== undefined && n > 0) found.add(n);
  }
  if (unit === 'page' && [...words.matchAll(A_PAGE)].length > 0) found.add(1);
  return found.size === 1 ? [...found][0] : undefined;
}
