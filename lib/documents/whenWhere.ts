/**
 * The lines of a flyer's words that say when, where and how to take part: dates and times, a place, a price or contact, and a
 * call to act. Read from the page's own text, bullets, table rows and figure, so a flyer's date or place is never left out of the
 * drawing. Pure: only the words given are used.
 */
import type { Page } from './model';

export interface WhenWhere {
  /** Dates and times, each as the person wrote it. */
  when: string[];
  /** The place: a street address, or the value of a location row. */
  where: string[];
  /** Prices, contact details and calls to act. */
  take: string[];
  /** Bullet items and table rows that are none of the above: they become the flyer's details. */
  details: string[];
  /** Other sentences of words: the lead under the title. */
  lead: string[];
}

const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const DATE = new RegExp(
  `\\b(${DAYS})\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?(${MONTHS})\\b|\\b(${MONTHS})\\.?\\s+\\d{1,2}(st|nd|rd|th)?\\b|\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b`,
  'i',
);
const TIME = /\b\d{1,2}([:.]\d{2})?\s?(am|pm|a\.m\.|p\.m\.)(?![a-z])|\b\d{1,2}:\d{2}\b|\b(noon|midday|midnight)\b/i;
const ADDRESS = /\b\d{1,5}[a-z]?\s+(?:[A-Za-z'.-]+\s+){0,4}(street|st|road|rd|avenue|ave|lane|ln|drive|dr|place|pl|court|ct|way|terrace|parade|crescent|close|boulevard|blvd|highway|hwy)\b/i;
const PLACE_LEAD = /^\s*(at|venue|location|where|place)\s*:?\s+/i;
const PRICE = /[$£€]\s?\d|\bfree\s+(entry|admission|event|entry)\b|\bentry\s+is\s+free\b|\b(cost|costs|price|prices|fee|fees|per\s+(season|person|head|ticket|night|hour|child|adult))\b/i;
const CONTACT = /@|https?:\/\/|\bwww\.|\b0\d{1,2}[ -]?\d{3,4}[ -]?\d{3,4}\b|\b(phone|email|tel|contact)\b\s*:/i;
const ACT = /\b(sign[ -]?up|sign[ -]?ups?|register|rsvp|book|buy|tickets?|join|bring|come along|visit|apply|enrol|donate|reply|let us know|call)\b/i;
/** Whether a line asks the reader to do something: sign up, book, join, call. */
export const isCallToAct = (line: string): boolean => ACT.test(line);
const WHERE_LABEL = /^(where|location|venue|place|address)$/i;
const WHEN_LABEL = /^(when|date|time|times|starts?|ends?|hours|dates)$/i;

/** Whether words hold a date or a time. */
export function holdsWhenWords(text: string): boolean {
  return DATE.test(text) || TIME.test(text);
}

/**
 * What a row of a two-column label and value table says, by the same rules as a line of words: a date or time row (its value reads
 * as a date or a time), a place row (any value), or neither. A row of neither stays in its table.
 */
export function rowKind(label: string, value: string): 'when' | 'where' | undefined {
  const l = label.trim();
  const v = value.trim();
  if (WHEN_LABEL.test(l) && (DATE.test(v) || TIME.test(v))) return 'when';
  if (WHERE_LABEL.test(l) && v !== '') return 'where';
  return undefined;
}

/** The words split into the pieces a flyer would set on their own: sentences, bullet-separated parts and lines. */
function pieces(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\s*[\u2022|;]\s*|\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function add(list: string[], line: string): void {
  if (!list.includes(line)) list.push(line);
}

/**
 * The when, where and take-part lines of a page, and the rest as details and lead. A line sits in one list only. A bullet is never a
 * date or a place by its time or its address alone: a programme item such as "7:00 pm The Lantern Band" is a detail.
 */
export function whenWhere(page: Page): WhenWhere {
  const out: WhenWhere = { when: [], where: [], take: [], details: [], lead: [] };
  const seen = new Set<string>();
  const sort = (line: string, from: 'words' | 'item', forced?: 'where' | 'when'): void => {
    if (seen.has(line)) return;
    seen.add(line);
    if (forced === 'where') return add(out.where, line);
    if (forced === 'when') return add(out.when, line);
    if (from === 'item') {
      if (PRICE.test(line) || CONTACT.test(line) || ACT.test(line)) return add(out.take, line);
      return add(out.details, line);
    }
    if (DATE.test(line) || TIME.test(line)) return add(out.when, line);
    if (ADDRESS.test(line) || PLACE_LEAD.test(line)) return add(out.where, line);
    if (PRICE.test(line) || CONTACT.test(line) || ACT.test(line)) return add(out.take, line);
    return add(out.lead, line);
  };
  for (const block of page.blocks) {
    if (block.type === 'text' || block.type === 'heading' || block.type === 'quote') for (const p of pieces(block.type === 'quote' ? block.text : block.text ?? '')) sort(p, 'words');
    else if (block.type === 'bullets') for (const item of block.items) sort(item.trim(), 'item');
    else if (block.type === 'stat') sort(`${block.value} ${block.label}`.trim(), 'item');
    else if (block.type === 'table') {
      for (const row of block.rows) {
        const [label = '', value = ''] = row.map(String);
        const text = `${label.trim()}: ${value.trim()}`;
        if (WHERE_LABEL.test(label.trim())) sort(value.trim(), 'item', 'where');
        else if (WHEN_LABEL.test(label.trim())) sort(text, 'item', 'when');
        else sort(text, 'item');
      }
    }
  }
  return out;
}
