/**
 * Whether a film is told by a voice: a story, or a request that asks for a narrator, storyteller or voice-over. In such a film a
 * shot with no line is a gap in the telling, so repeated lines are asked again and kept, and no two shots in a row may be silent.
 * Pure.
 */

const NARRATED_WORDS = /\b(narrat(?:or|ed|ion|ing)|storytell(?:er|ers|ing)|voice[- ]?overs?|told by)\b/i;

/** True when the film is told by a voice: its kind is a story, or the words ask for a narrator. */
export function isNarrated(words: string, kind?: string): boolean {
  return kind === 'story' || NARRATED_WORDS.test(words);
}

/** A story's invented people, events and times are allowed; real claims, brands, contacts and web addresses are still checked. */
export function isFiction(kind?: string): boolean {
  return kind === 'story';
}

/** Two shots in a row with no line in a narrated film: the most silence a told film may have. */
export const MOST_SILENT_IN_A_ROW = 1;

/** Would a film with these lines (empty for silent) have more silent shots in a row than allowed, once shot `index` is silent? */
export function silentRunAfter(lines: string[], index: number): boolean {
  let run = 0;
  for (let i = 0; i < lines.length; i++) {
    const silent = i === index || !lines[i]!.trim();
    run = silent ? run + 1 : 0;
    if (run > MOST_SILENT_IN_A_ROW) return true;
  }
  return false;
}
