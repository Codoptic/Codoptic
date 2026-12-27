import { untrustedFrame } from '@/lib/security/untrustedFrame';
import type { ResearchRecord } from './types';

/** Pure text helpers: the code checks that do not depend on a model. */

/** Spaces, quotes and dashes are folded so a quote survives typography changes. Case and words are not changed. */
export function normaliseForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the quote is non-trivial and occurs in the text after normalising. */
export function quoteInText(quote: string, text: string): boolean {
  const q = normaliseForMatch(quote);
  if (q.length < 12) return false;
  return normaliseForMatch(text).includes(q);
}

/** A window of the passage around the first quote, for a model judge. Falls back to the start of the text. */
export function excerptAround(text: string, quotes: string[], radius = 1500): string {
  const body = normaliseForMatch(text);
  for (const quote of quotes) {
    const q = normaliseForMatch(quote);
    const at = q ? body.indexOf(q) : -1;
    if (at >= 0) return body.slice(Math.max(0, at - radius), at + q.length + radius);
  }
  return body.slice(0, radius * 2);
}

/** Markers the writer uses: [F3] for a finding. Removed before figures are read. */
export const FINDING_MARK = /\[F(\d+)\]/g;

export function findingIdsIn(sentence: string): string[] {
  return [...sentence.matchAll(FINDING_MARK)].map((m) => `F${m[1]}`);
}

/**
 * Figures that must be found in a cited passage: numbers of two or more digits, or with a decimal point. A single digit
 * is left out, as it is usually a list number or a step.
 */
export function figuresIn(sentence: string): string[] {
  const dates = datesIn(sentence);
  const bare = dateless(sentence).replace(FINDING_MARK, ' ').replace(/\[\d+\]/g, ' ');
  const found = bare.match(/\d+(?:[.,]\d+)*/g) ?? [];
  const out = new Set<string>(dates);
  for (const raw of found) {
    const figure = raw.replace(/,(?=\d{3}(?!\d))/g, '').replace(/\.$/, '');
    if (figure.replace(/\D/g, '').length >= 2 || figure.includes('.')) out.add(figure);
  }
  return [...out];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WRITTEN_DATE = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})\b|\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;

/** Every date in the text as YYYY-MM-DD, whether it is written as 2025-03-14, 14 March 2025 or March 14, 2025. */
function datesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(ISO_DATE)) out.add(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of text.matchAll(WRITTEN_DATE)) {
    const day = (m[1] ?? m[5] ?? '').padStart(2, '0');
    const month = MONTHS.indexOf((m[2] ?? m[4] ?? '').toLowerCase());
    const year = m[3] ?? m[6] ?? '';
    if (month >= 0) out.add(`${year}-${String(month + 1).padStart(2, '0')}-${day}`);
  }
  return out;
}

/** The text with every date taken out, so its day and month digits are not read as figures. */
function dateless(text: string): string {
  return text.replace(ISO_DATE, ' ').replace(WRITTEN_DATE, ' ');
}

/** True when the figure appears in the text as a whole number, with thousands commas ignored. A date is found in any written form. */
export function figureInText(figure: string, text: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(figure)) return datesIn(text).has(figure);
  const body = normaliseForMatch(text).replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(body);
}

/** Splits one Markdown line into sentences. A split needs a full stop, ! or ? followed by a capital, digit or bracket. */
export function splitSentences(line: string): string[] {
  const parts = line.split(/(?<=[.!?])\s+(?=[A-Z0-9[("'])/);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/**
 * The first whole JSON object in a model reply, or null. Fences and prose around it are ignored, and so is what follows it: a model
 * that sent its answer twice in one reply had both thrown away (live, 27 December 2026).
 */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  for (let start = raw.indexOf('{'); start >= 0; start = raw.indexOf('{', start + 1)) {
    const end = objectEnd(raw, start);
    if (end < 0) continue;
    try {
      return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      // Braces in the prose before it, such as "{id}".
      start = end;
    }
  }
  return null;
}

/** Where the object that opens at `start` closes, with braces inside its strings left out; -1 when it never does. */
function objectEnd(raw: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < raw.length; i += 1) {
    const char = raw[i];
    if (quoted) {
      if (char === '\\') i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) return i;
  }
  return -1;
}

/**
 * Wraps text from the web or a local document the way the code base labels external content. A page that tries to close
 * the tag cannot end the block early.
 */
export function untrusted(body: string): string {
  return untrustedFrame(body);
}

/** A date as YYYY-MM-DD, whatever form a page or search engine gave it in; null when it is not a date. */
export function isoDay(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  const plain = text.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (plain) return plain;
  const at = Date.parse(text);
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
}

export function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // A service's error body, as in `422 Unprocessable Entity: {"error":{"message":"The page returned HTTP 404."}}`: its own words only.
  const said = message.match(/"message"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1];
  return (said ? said.replace(/\\(["\\/])/g, '$1') : message).slice(0, 240);
}

export function isAbort(err: unknown): boolean {
  const name = (err as { name?: string })?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/** The Markdown with the day it was researched under the title, for copying and downloading. */
export function exportMarkdown(record: Pick<ResearchRecord, 'markdown' | 'createdAt'>): string {
  const dated = `Researched ${researchedOn(record.createdAt)}.`;
  return /^# .+$/m.test(record.markdown) ? record.markdown.replace(/^(# .+)$/m, `$1\n\n${dated}`) : `${dated}\n\n${record.markdown}`;
}

/** The day a report was researched, as the page and the export show it: "27 December 2026". */
export function researchedOn(at: number): string {
  return new Date(at).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
}
