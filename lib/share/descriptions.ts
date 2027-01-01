/**
 * Descriptions that say something a board does not show. A picture's alt text, an aria-label or a title is read out to a blind visitor,
 * so it stays; but the owner is shown each one that has a word the board does not show anywhere, before the link is made.
 * Pure: it reads the copy's markup text, so it runs on the Mac with no browser.
 */
import type { ShareSnapshot } from './snapshot';

const DESCRIPTION_ATTR = /\s(?:alt|aria-label|title)="([^"]*)"/g;
const WORD = /[A-Za-z]{3,}/g;

const decode = (text: string) =>
  text.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The words a board shows: its text content, without tags, attributes or the copy's own data. */
function visibleWords(html: string): Set<string> {
  const text = decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' '));
  return new Set((text.toLowerCase().match(WORD) ?? []));
}

/** The descriptions in the copy that have a word no board shows. Each is returned once, as the text given. */
export function descriptionsToReview(snapshot: ShareSnapshot): string[] {
  const out: string[] = [];
  for (const board of snapshot.boards) {
    const shown = visibleWords(board.html);
    for (const match of board.html.matchAll(DESCRIPTION_ATTR)) {
      const text = decode(match[1] ?? '').trim();
      if (!text) continue;
      const words = text.toLowerCase().match(WORD) ?? [];
      if (words.some((word) => !shown.has(word)) && !out.includes(text)) out.push(text.slice(0, 200));
    }
  }
  return out;
}
