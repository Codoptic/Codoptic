/**
 * What the person has typed on this phone and not yet sent: drafts, line comments and messages held while the line is down.
 * Kept in this browser only, for a day, so a reload, a lock or a tapped notification does not lose it.
 */

export const KEEP_MS = 24 * 60 * 60_000;
const PREFIX = 'codoptic:phone-kept:';

interface Stored<T> { value: T; at: number }

/** The value kept under this name, or null when there is none or it is over a day old. */
export function keptAt<T>(name: string, now = Date.now(), maxAge = KEEP_MS): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + name);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Stored<T>;
    if (!stored || typeof stored.at !== 'number' || now - stored.at > maxAge) {
      localStorage.removeItem(PREFIX + name);
      return null;
    }
    return stored.value;
  } catch {
    // Without storage nothing is kept, which is only less helpful.
    return null;
  }
}

/** Keeps a value under this name. Null, or an empty list, clears it. */
export function keep<T>(name: string, value: T | null, now = Date.now()): void {
  try {
    if (value === null || (Array.isArray(value) && value.length === 0) || value === '') localStorage.removeItem(PREFIX + name);
    else localStorage.setItem(PREFIX + name, JSON.stringify({ value, at: now } satisfies Stored<T>));
  } catch {
    // A full or blocked store keeps nothing; the words stay on the screen until they are sent.
  }
}

/** What the person typed in one box: the words, and the names of pictures and files that were attached (not the files). */
export interface Draft { text: string; names: string[] }

export const draftOf = (scope: string): Draft | null => keptAt<Draft>(`draft:${scope}`);
export const saveDraft = (scope: string, draft: Draft): void => keep(`draft:${scope}`, draft.text || draft.names.length ? draft : null);

/** A message sent while the line was down. It goes once the line is back, under the same name, so the Mac counts it once. */
export interface Held { requestId: string; runId: string; sessionId: string; text: string; at: number }
/** Held messages for every session. They are never dropped by age: only sending one, or the person discarding it, removes it. */
export const heldQueue = (): Held[] => keptAt<Held[]>('held', Date.now(), Infinity) ?? [];
export const saveHeldQueue = (held: Held[]): void => keep('held', held.length ? held : null);
