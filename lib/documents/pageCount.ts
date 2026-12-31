/**
 * The number of pages the person asked for, read only from their own words: "4 pages", "four-page report", "a page".
 * Two different counts in the words give no answer, and so does no count at all.
 */

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const COUNT = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[- ]pages?\b/gi;
const A_PAGE = /\ba[- ](?:single[- ])?page\b/gi;

export function pagesAsked(words: string): number | undefined {
  const found = new Set<number>();
  for (const match of words.matchAll(COUNT)) {
    const word = match[1]!.toLowerCase();
    const n = /^\d+$/.test(word) ? Number(word) : WORDS[word];
    if (n !== undefined && n > 0) found.add(n);
  }
  if ([...words.matchAll(A_PAGE)].length > 0) found.add(1);
  return found.size === 1 ? [...found][0] : undefined;
}
