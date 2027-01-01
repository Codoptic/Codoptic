/** What the chat last saw: how far it was scrolled, its full height and its visible height. */
export type ChatLook = { top: number; height: number; view: number };

/**
 * Whether the chat keeps following its end after a scroll or a size change. Near the end it always follows. Away from the end, a
 * scroll up leaves the end when the reader caused it (a wheel, a touch or a press on the chat), or when the sizes did not change
 * (so the page did not move under them). A scroll up that comes with a size change and no reader action is the page moving, and
 * the end is kept.
 */
export function followsEnd(prev: { atEnd: boolean; look: ChatLook }, now: ChatLook & { distanceFromEnd: number }, readerScrolling: boolean): boolean {
  if (now.distanceFromEnd < 80) return true;
  const sizeChanged = prev.look.height !== now.height || prev.look.view !== now.view;
  const scrolledUp = now.top < prev.look.top;
  if (scrolledUp && (readerScrolling || !sizeChanged)) return false;
  return prev.atEnd;
}
