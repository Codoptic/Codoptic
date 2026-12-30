/**
 * Several fields of one form in one call, and what a page changed after an action. Both are plain functions so the tools
 * can keep their checks in one place.
 */
import { text } from '../tool';

export const FIELDS_MAX = 12;
/** The most a field may hold. Anything longer is refused, so no more is typed than the person was shown. */
export const TYPE_MAX = 5_000;

export interface FormField {
  ref: string;
  text: string;
}

const REF = /^e\d{1,4}$/;

/** The fields of one call, or the reason they are not usable. Each field needs a ref from browse_read and its words. */
export function fieldsOf(input: unknown): { ok: true; fields: FormField[] } | { ok: false; why: string } {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, why: 'Give the fields as a list of { ref, text }, from browse_read.' };
  if (input.length > FIELDS_MAX) return { ok: false, why: `Fill at most ${FIELDS_MAX} fields in one call. Fill the rest in another call.` };
  const fields: FormField[] = [];
  for (const item of input) {
    const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const ref = text(row.ref, 10);
    if (!REF.test(ref)) return { ok: false, why: `The ref ${ref || '(none)'} is not one from browse_read, such as e4.` };
    if (typeof row.text !== 'string') return { ok: false, why: `Give the words for ${ref}.` };
    if (row.text.length > TYPE_MAX) return { ok: false, why: `The words for ${ref} are longer than ${TYPE_MAX} characters, so they are not typed. Type them in parts.` };
    fields.push({ ref, text: row.text });
  }
  return { ok: true, fields };
}

/** A page as Tic saw it: where it was, what it was called, and its visible words (the first part). */
export interface PageSnap {
  url: string;
  title: string;
  words: string;
}

/** What changed from one look to the next, in words a person can read. Nothing changed is said plainly. */
export function changeLine(before: PageSnap, after: PageSnap): string {
  const parts: string[] = [];
  if (before.url !== after.url) parts.push(`The address changed to ${after.url}.`);
  if (before.title !== after.title) parts.push(`The title is now "${after.title}".`);
  if (before.words !== after.words) parts.push('The words on the page changed.');
  return parts.length ? parts.join(' ') : 'Nothing on the page changed.';
}

/** The keys Tic may press on a page. Anything else is refused by name. */
export const PAGE_KEYS = ['Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape', 'Enter', 'PageUp', 'PageDown', 'Home', 'End'] as const;

const ON_WORDS = new Set(['yes', 'y', 'on', 'tick', 'ticked', 'check', 'checked', 'true']);
const OFF_WORDS = new Set(['no', 'n', 'off', 'untick', 'unticked', 'uncheck', 'unchecked', 'false']);

/** A tick box or radio button's wanted state, from plain words. Anything else is not a choice, so it is refused. */
export function stateWords(value: string): boolean | undefined {
  const word = value.trim().toLowerCase();
  if (ON_WORDS.has(word)) return true;
  if (OFF_WORDS.has(word)) return false;
  return undefined;
}
