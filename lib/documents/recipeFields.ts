/**
 * Field readers shared by the recipes. Text that is missing or still a placeholder is left out and never shown, and
 * a figure that is not a number is left out too. Money is worked out in cents, so totals add up exactly.
 */
import type { Block, DocumentModel, Page } from './model';

export type Loose = Record<string, unknown>;
export type RecipeResult = { ok: true; document: DocumentModel; checks?: string[] } | { ok: false; errors: string[] };

export const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A placeholder is a bracketed or unfinished word, which is never shown to the person. */
const PLACEHOLDER = /^\s*(?:[[<{].*[\]>}]|tbc|tba|tbd|xx+|n\/a|\?+)\s*$/i;

/** Text from a field: trimmed, and empty when it is missing, not text, or a placeholder. */
export function clean(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return PLACEHOLDER.test(text) ? '' : text;
}

/** Lines from a field that may be text (one line per line break), a list, or an object of named lines. */
export function linesOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linesOf);
  if (typeof value === 'string') return value.split(/\r?\n/).map(clean).filter(Boolean);
  return [];
}

/** Sender or recipient: an object with a name, role, organisation and address, or plain text lines. */
export function partyLines(value: unknown, keys: string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => partyLines(item, keys));
  if (!isObject(value)) return linesOf(value);
  return keys.flatMap((k) => linesOf(value[k]));
}

/** A paragraph list: text items, and any stray word that is not text is dropped. */
export function paragraphsOf(value: unknown): string[] {
  if (typeof value === 'string') return linesOf(value);
  if (!Array.isArray(value)) return [];
  return value.map((item) => (isObject(item) ? clean(item.text) : clean(item))).filter(Boolean);
}

/** The objects in a list field; anything else in the list is dropped. */
export function itemsOf(value: unknown): Loose[] {
  return (Array.isArray(value) ? value : []).filter(isObject);
}

export const textBlock = (text: string): Block => ({ type: 'text', text });

/** Each page after the first starts on a new page, so sections and parts never share a page. */
export function startPages(pages: Page[]): Page[] {
  return pages.map((page, i) => (i === 0 ? page : { ...page, newPage: true }));
}

/** A number from a field: a number, or text such as "$1,200", "10%" or "2". Undefined when there is no number. */
export function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[$,%\s]/g, '');
  if (!text) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

/** Dollars and cents from whole cents: 154220 is $1,542.20. The sign goes before the dollar sign. */
export function money(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '-' : ''}$${whole}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
}
