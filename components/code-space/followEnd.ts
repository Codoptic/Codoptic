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
 *
 * Sizes miss one case: a line that shrinks and grows back within one frame moves the chat up and leaves every size as it was. After "Keep and
 * check" that stopped the chat 40 pixels from its end, and the result came in out of sight (2 January 2027). `mayBeReader` is false when
 * the content changed at that moment and the reader had touched nothing. A move of more than a screen is theirs all the same (find in page).
 */
export function followsEnd(prev: { atEnd: boolean; look: ChatLook }, now: ChatLook & { distanceFromEnd: number }, mayBeReader = true): boolean {
  const up = prev.look.top - now.top;
  const byPage = Math.max(0, prev.look.height - now.height) + Math.max(0, now.view - prev.look.view);
  if (up > byPage + READER_PX && (mayBeReader || up > now.view)) return false;
  return now.distanceFromEnd < NEAR_PX || prev.atEnd;
}

/** A wheel's momentum and a smooth key scroll go on this long after the last event. */
const READER_MS = 1_000;
/** The scroll event comes a frame after the change that caused it. */
const CHANGE_MS = 150;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);

/** Watches the chat for what tells a reader's scroll from the page's own. */
export function watchReader(box: HTMLElement, now: () => number = () => performance.now()): { mayBeReader: () => boolean; stop: () => void } {
  let touched = -Infinity;
  let changed = -Infinity;
  let held = false;
  const touch = () => { touched = now(); };
  const press = () => { held = true; };
  const release = () => { if (held) touch(); held = false; };
  const key = (event: KeyboardEvent) => {
    const typing = event.target instanceof HTMLElement && event.target.matches('input, textarea, [contenteditable="true"]');
    if (SCROLL_KEYS.has(event.key) && !typing) touch();
  };
  const passive = { passive: true } as const;
  box.addEventListener('wheel', touch, passive);
  box.addEventListener('touchmove', touch, passive);
  box.addEventListener('pointerdown', press, passive);
  window.addEventListener('pointerup', release, passive);
  window.addEventListener('pointercancel', release, passive);
  window.addEventListener('keydown', key, passive);
  const changes = new MutationObserver(() => { changed = now(); });
  changes.observe(box, { childList: true, subtree: true, characterData: true, attributes: true });
  return {
    // A wheel over an app card's frame scrolls the chat and never reaches it, so a pointer there counts as the reader.
    mayBeReader: () => held || now() - touched < READER_MS || now() - changed > CHANGE_MS || box.querySelector('iframe:hover') !== null,
    stop: () => {
      changes.disconnect();
      box.removeEventListener('wheel', touch);
      box.removeEventListener('touchmove', touch);
      box.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('keydown', key);
    },
  };
}
