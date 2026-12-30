/**
 * Chooses which memories go into the prompt. Memory is kept whole; only what is shown is limited, so a long memory does not
 * fill every reply. Order: what is clearly about the current message, then what the person wrote or kept, then what
 * shares a word with it, then the newest.
 */
import type { MemoryItem } from './types';

/** Characters of memory the prompt may carry: about a page. */
export const MEMORY_CHARS = 3_000;

const SMALL_WORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'what', 'when', 'where', 'your', 'have', 'has', 'is', 'are', 'was', 'were', 'my', 'me', 'i',
  'to', 'of', 'in', 'on', 'at', 'do', 'does', 'did', 'about', 'can', 'you', 'she', 'he', 'they', 'it', 'its', 'a', 'an', 'be', 'or', 'not',
  'so', 'if', 'but', 'from', 'by', 'how', 'will', 'should', 'would', 'could', 'there', 'their', 'our', 'we',
]);

/** The words that count when matching a fact to a message: three or more letters, without the small words. */
export const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !SMALL_WORDS.has(word)));

/** Characters one fact takes in the prompt: its line, a dash, a space and a line break. */
const lineSize = (item: MemoryItem) => item.text.length + 3;

export interface PickedMemory {
  /** The facts to put in the prompt, most important first. */
  shown: MemoryItem[];
  /** How many were left out for the budget. */
  left: number;
}

/** Ranks memory for one message and keeps what fits in the budget. */
export function pickMemory(items: readonly MemoryItem[], message: string, budget = MEMORY_CHARS): PickedMemory {
  const asked = wordsOf(message);
  const ranked = items.map((item) => {
    const shared = [...wordsOf(item.text)].filter((word) => asked.has(word)).length;
    const own = item.origin === 'you' || item.typed === true;
    // Two shared words: the message is clearly about this fact. One: it is related. None: only the person's own facts go first.
    const rank = shared >= 2 ? 0 : own ? 1 : shared >= 1 ? 2 : 3;
    return { item, rank };
  });
  ranked.sort((a, b) => a.rank - b.rank || b.item.at - a.item.at);
  const shown: MemoryItem[] = [];
  let used = 0;
  for (const { item } of ranked) {
    const size = lineSize(item);
    if (used + size > budget) continue;
    used += size;
    shown.push(item);
  }
  return { shown, left: items.length - shown.length };
}
