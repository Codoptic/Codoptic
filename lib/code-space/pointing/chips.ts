/**
 * The points waiting in the message box: added, edited, removed, capped, and kept with the draft in this browser tab so that a
 * reload brings them back. Pure apart from sessionStorage, so the composer and the tests share it.
 */
import { POINT_CHIPS_MAX, POINT_NOTE_MAX, cleanPointed, type Pointed } from './format';

export { POINT_CHIPS_MAX };

export function addChip(items: Pointed[], pick: Pointed): { items: Pointed[]; full: boolean } {
  if (items.length >= POINT_CHIPS_MAX) return { items, full: true };
  return { items: [...items, pick], full: false };
}

export const updateNote = (items: Pointed[], id: string, note: string): Pointed[] =>
  items.map((p) => (p.id === id ? { ...p, note: note.slice(0, POINT_NOTE_MAX) } : p));

/**
 * "Send now" goes to the running agent as text only: a steer cannot carry a picture. Points with a picture therefore stay in the
 * box, with their words and picture, for the next message; the rest go now as words.
 */
export function splitForSteer(items: Pointed[]): { now: Pointed[]; later: Pointed[] } {
  return { now: items.filter((p) => !p.picture), later: items.filter((p) => p.picture) };
}

export const removeChip = (items: Pointed[], id: string): Pointed[] => items.filter((p) => p.id !== id);

const keyOf = (sessionId: string) => `codoptic.pointed.${sessionId || 'new'}`;

/** Kept for the conversation in this tab. A picture too big for the store is dropped, and the chip is kept without it. */
export function savePointed(sessionId: string, items: Pointed[]): void {
  try {
    if (!items.length) return void sessionStorage.removeItem(keyOf(sessionId));
    try {
      sessionStorage.setItem(keyOf(sessionId), JSON.stringify(items));
    } catch {
      sessionStorage.setItem(keyOf(sessionId), JSON.stringify(items.map((p) => ({ ...p, picture: null }))));
    }
  } catch {
    // Storage is full or closed: the points stay in the box until the page is left.
  }
}

/** What was kept for the conversation. Anything that is not a clean point is left out. */
export function loadPointed(sessionId: string): Pointed[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(keyOf(sessionId)) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.map((one) => cleanPointed(one)).filter((p): p is Pointed => p !== null && p.id !== '').slice(0, POINT_CHIPS_MAX);
  } catch {
    return [];
  }
}
