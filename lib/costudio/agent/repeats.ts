/**
 * Finds a shot that says, or shows, what an earlier shot already did. Compared by meaning, not by exact words: the words that
 * carry the meaning are kept, filler and the place names a film is about are set aside, and near-synonyms are joined. Pure.
 */

const FILLER = new Set(
  'a an the and or but of to for on in at with by from as is are was be it its this that these you your our we us i my me he she they them his her their there here so do does not no yes every each all just very some more most than then also one two open close closed visit come get make made see find day hill street picture pictures shot shots view image frame still'.split(' '),
);
const SAME: Record<string, string> = {
  bake: 'bake', baked: 'bake', baking: 'bake', bakes: 'bake',
  bread: 'bread', loaf: 'bread', loaves: 'bread', sourdough: 'bread', rye: 'bread',
  fresh: 'fresh', freshly: 'fresh',
  morning: 'daily', mornings: 'daily', daily: 'daily', everyday: 'daily',
};
const MIN_SHARED = 2;
/** Lines may share a little more of their meaning than pictures, which share their light and place as a matter of course. */
export const MIN_RATIO = { line: 0.4, picture: 0.6 } as const;
/** Two lines that share this much of their meaning are the same line: a told film keeps its words only when they say something new. */
export const NEARLY_SAME = 0.8;

/** The words that carry a text's meaning, joined where they mean the same. */
export function meaningWords(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (raw.length < 3 || FILLER.has(raw)) continue;
    let word = SAME[raw];
    if (!word) {
      word = raw;
      for (const suffix of ['ing', 'ed', 'ly', 'es', 's']) {
        if (word.length > 4 && word.endsWith(suffix)) {
          word = word.slice(0, -suffix.length);
          break;
        }
      }
      word = SAME[word] ?? word;
    }
    out.add(word);
  }
  return [...out];
}

/** True when two texts share at least two meaning words, and at least two in five of the shorter text's. */
export function sameMeaning(a: string, b: string, ratio: number = MIN_RATIO.line): boolean {
  const x = new Set(meaningWords(a));
  const y = meaningWords(b);
  if (x.size === 0 || y.length === 0) return false;
  const shared = y.filter((w) => x.has(w)).length;
  return shared >= MIN_SHARED && shared / Math.min(x.size, y.length) >= ratio;
}

/** True when two lines say the same thing: at least 80 in 100 of the shorter line's meaning words are in the other. */
export function nearlySameLine(a: string, b: string): boolean {
  return sameMeaning(a, b, NEARLY_SAME);
}

/** Each shot (1-based) that says what an earlier shot already said, with the first such earlier shot. Empty lines never repeat. */
export function repeatsIn(items: Array<{ text: string; kind: 'line' | 'picture' }>): Array<{ shot: number; of: number }> {
  const ratio = MIN_RATIO[items[0]?.kind ?? 'line'];
  const found: Array<{ shot: number; of: number }> = [];
  items.forEach((item, i) => {
    if (!item.text.trim()) return;
    const j = items.slice(0, i).findIndex((earlier) => earlier.text.trim() && sameMeaning(earlier.text, item.text, ratio));
    if (j >= 0) found.push({ shot: i + 1, of: j + 1 });
  });
  return found;
}
