/**
 * Reads the size a person names in plain words ("LinkedIn banner", "A4", "16:9") into a size key. The first rule that matches
 * wins, so the more specific words come first: a "web page" is a web section, not a page. Pure.
 */
import type { SizeKey } from './types';

const RULES: Array<[RegExp, SizeKey]> = [
  [/\b(banner|header image|cover photo|cover image|wide)\b/i, 'wide'],
  [/\b(stor(y|ies)|reels?|9:16)\b/i, 'story'],
  [/\b(phone|mobile|app screen)\b/i, 'phone'],
  [/\b(web ?(page|site|section)|website|landing page)\b/i, 'web'],
  [/\b(a3|poster)\b/i, 'poster'],
  [/\b(instagram|square|1:1)\b/i, 'square'],
  [/\b(16:9|slides?|decks?|presentation)\b/i, 'slide'],
  [/\b(a4|letter) landscape\b|\blandscape (a4|page|handout)\b/i, 'page-landscape'],
  [/\b(a4|document|handout|report)\b/i, 'page'],
];

/** The size key the words name, or undefined when they name none. */
export function sizeFromWords(words: string): SizeKey | undefined {
  for (const [pattern, size] of RULES) if (pattern.test(words)) return size;
  return undefined;
}
