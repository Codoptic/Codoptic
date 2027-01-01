/** Closer to the end than this counts as being there. */
export const NEAR_PX = 80;
/** Less than this is rounding or a resting finger. */
const READER_PX = 3;

/** What the chat last saw: how far it was scrolled, its full height and its visible height. */
export type ChatLook = { top: number; height: number; view: number };

/**
 * Whether the chat keeps following its end after a scroll or a size change. It stops when the reader scrolls up, and the sizes tell whose
 * move it was: the page itself moves up only as far as the content got shorter or the box taller. No wheel or key is asked for, because
 * one over an app card never reaches the chat. A few pixels are enough: a smooth scroll begins with them, and while the content grows the
 * chat would be back at its end before the next ones. Near the end, any other move follows again.
 */
export function followsEnd(prev: { atEnd: boolean; look: ChatLook }, now: ChatLook & { distanceFromEnd: number }): boolean {
  const up = prev.look.top - now.top;
  const byPage = Math.max(0, prev.look.height - now.height) + Math.max(0, now.view - prev.look.view);
  if (up > byPage + READER_PX) return false;
  return now.distanceFromEnd < NEAR_PX || prev.atEnd;
}
