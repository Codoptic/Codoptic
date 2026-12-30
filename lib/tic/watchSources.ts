/**
 * The watch sources beyond mail and whole pages: a folder for new files, a price or number on a page, a part of a page, and
 * calendar changes. Each check returns only what is new since the last one, so a watch wakes Tic once per real change.
 * Text from pages, folders and calendars is data, never an instruction. Nothing here calls a model.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { groupOf } from './tidy/classify';
import { guardFolder } from './tidy/scan';
import type { Watch, WatchSource } from './types';

export const FAILURES_TO_TELL = 3;
/** A new file is reported only once its size and time have stayed the same this long: a download is reported once. */
export const SETTLE_MS = 2 * 60_000;

export type FolderSource = Extract<WatchSource, { kind: 'folder' }>;
export type NumberSource = Extract<WatchSource, { kind: 'number' }>;
export type CalendarSource = Extract<WatchSource, { kind: 'calendar' }>;

export interface SourceDeps {
  fetchPage(url: string): Promise<{ title: string | null; text: string }>;
  calendar?(ticId: string, days: number): Promise<string[]>;
}

export interface SourceCheck {
  watch: Watch;
  lines: string[];
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

/**
 * New or changed files in one folder. The first check only learns what is there. A file is reported once, after its size
 * and time have stayed the same for SETTLE_MS, so a download still growing is not reported. Every file is remembered, however
 * many there are, so nothing is reported again.
 */
export async function checkFolder(watch: Watch, source: FolderSource, now: number): Promise<SourceCheck> {
  const refused = await guardFolder(source.path);
  if (refused) throw new Error(refused);
  const entries = await readdir(source.path, { withFileTypes: true });
  const current = new Map<string, { name: string; kind?: string }>();
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(source.path, entry.name);
    const info = await lstat(full).catch(() => null);
    // Links, folders, and cloud placeholders (zero bytes here) are never reported as new files.
    if (!info || info.isSymbolicLink() || !info.isFile() || info.size === 0) continue;
    const kind = groupOf(entry.name);
    if (source.groups?.length && (!kind || !source.groups.includes(kind))) continue;
    current.set(sha(`${entry.name}|${info.size}|${Math.round(info.mtimeMs)}`), { name: entry.name, kind });
  }
  if (!watch.primed) return { watch: { ...watch, seen: [...current.keys()], pending: {}, primed: true }, lines: [] };
  const seen = new Set(watch.seen);
  const pending: Record<string, number> = {};
  const nextSeen: string[] = [];
  const lines: string[] = [];
  for (const [key, file] of current) {
    if (seen.has(key)) {
      nextSeen.push(key);
      continue;
    }
    const firstSeen = watch.pending?.[key];
    if (firstSeen === undefined) {
      pending[key] = now;
    } else if (now - firstSeen >= SETTLE_MS) {
      lines.push(`New or changed file in ${path.basename(source.path)}: ${file.name}${file.kind ? ` (${file.kind})` : ''}`);
      nextSeen.push(key);
    } else {
      pending[key] = firstSeen;
    }
  }
  return { watch: { ...watch, seen: nextSeen, pending, primed: true }, lines };
}

/** Which character is the decimal point on this page, decided from the reading and then from the page's other prices. */
export function decimalFor(page: string, raw: string): '.' | ',' {
  const digits = raw.replace(/[^\d.,]/g, '');
  const dot = digits.lastIndexOf('.');
  const comma = digits.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) return dot > comma ? '.' : ',';
  const sep = dot >= 0 ? '.' : comma >= 0 ? ',' : undefined;
  if (!sep) return '.';
  const parts = digits.split(sep);
  // A separator repeated is grouping, so the other character is the decimal point.
  if (parts.length > 2) return sep === '.' ? ',' : '.';
  const after = parts[1]?.length ?? 0;
  if (after !== 3) return sep;
  // Three digits after one separator: 1.899 could be a price or a thousand. The page's own prices decide; otherwise a point.
  const dotPrices = (page.match(/\d\.\d{2}(?!\d)/g) ?? []).length;
  const commaPrices = (page.match(/\d,\d{2}(?!\d)/g) ?? []).length;
  return commaPrices > dotPrices ? ',' : '.';
}

/** Parses a price or number as the page wrote it, with the decimal mark decided for the watch. */
export function parseNumber(raw: string, decimal?: '.' | ','): number | undefined {
  const digits = raw.replace(/[^\d.,\s-]/g, '').trim().replace(/\s+/g, '');
  if (!/\d/.test(digits)) return undefined;
  const mark = decimal ?? decimalFor('', raw);
  const normal = mark === '.' ? digits.replace(/,/g, '') : digits.replace(/\./g, '').replace(',', '.');
  const value = Number(normal);
  return Number.isFinite(value) ? value : undefined;
}

/** The first number written after the label on the page, as it is written. Throws when the label or a number is missing. */
export function numberAfter(text: string, label: string): string {
  const flat = text.replace(/\s+/g, ' ');
  const at = flat.toLowerCase().indexOf(label.toLowerCase());
  if (at < 0) throw new Error(`Could not find “${label}” on the page. The page layout may have changed.`);
  const after = flat.slice(at + label.length, at + label.length + 80);
  const found = /[^\d]{0,12}?((?:[A-Z]{0,3}\s?)?[$€£¥]?\s?\d[\d.,\s]*\d|\d)/.exec(after);
  if (!found?.[1]) throw new Error(`Found “${label}” on the page, but no number after it. The format may have changed.`);
  return found[1].trim();
}

/**
 * A price or number on a page. The decimal mark is decided at the first reading and kept. A change is reported with both
 * values as the page wrote them. A watch with a limit reports when the value crosses into the range, once per crossing.
 */
export async function checkNumber(watch: Watch, source: NumberSource, deps: SourceDeps): Promise<SourceCheck> {
  const page = await deps.fetchPage(source.url);
  const raw = numberAfter(page.text, source.label).trim();
  const decimal = watch.decimal ?? decimalFor(page.text, raw);
  const value = parseNumber(raw, decimal);
  if (value === undefined) throw new Error(`Could not read the number “${raw}” next to “${source.label}”.`);
  const next: Watch = { ...watch, lastValue: String(value), lastRaw: raw, decimal, primed: true };
  if (!watch.primed || watch.lastValue === undefined) return { watch: next, lines: [] };
  const previous = Number(watch.lastValue);
  const before = watch.lastRaw ?? watch.lastValue;
  if (source.below !== undefined || source.above !== undefined) {
    const inRange = (item: number) => (source.below !== undefined && item < source.below) || (source.above !== undefined && item > source.above);
    if (!inRange(value) || inRange(previous)) return { watch: next, lines: [] };
    const limit = source.below !== undefined && value < source.below ? `below ${source.below}` : `above ${source.above}`;
    return { watch: next, lines: [`${source.label} is now ${raw} on ${source.url}, ${limit}. It was ${before}.`] };
  }
  if (previous === value) return { watch: next, lines: [] };
  return { watch: next, lines: [`${source.label} changed from ${before} to ${raw} on ${source.url}`] };
}

/** A part of a page, between two words the person gave. Reported when the text of that part changes. */
export async function checkPagePart(watch: Watch, source: Extract<WatchSource, { kind: 'page' }>, deps: SourceDeps): Promise<SourceCheck> {
  const page = await deps.fetchPage(source.url);
  const flat = page.text.replace(/\s+/g, ' ');
  const from = source.partFrom ? flat.toLowerCase().indexOf(source.partFrom.toLowerCase()) : 0;
  if (from < 0) throw new Error(`Could not find “${source.partFrom}” on the page. The page layout may have changed.`);
  const endAt = source.partTo ? flat.toLowerCase().indexOf(source.partTo.toLowerCase(), from + (source.partFrom?.length ?? 0)) : -1;
  const part = flat.slice(from, endAt > from ? endAt : from + 2_000);
  const hash = sha(part);
  const next: Watch = { ...watch, pageHash: hash, primed: true };
  if (!watch.primed || watch.pageHash === hash) return { watch: next, lines: [] };
  return { watch: next, lines: [`The part of ${source.url} from “${source.partFrom ?? 'the top'}” changed.`] };
}

/** Calendar events in the next days. A new or moved event is reported with its time; a removed one is named with its title and time. */
export async function checkCalendar(ticId: string, watch: Watch, source: CalendarSource, deps: SourceDeps): Promise<SourceCheck> {
  if (!deps.calendar) throw new Error('Calendar is not connected, so this watch cannot look.');
  const events = (await deps.calendar(ticId, source.days)).slice(0, 500);
  const lines: string[] = [];
  if (watch.primed) {
    const before = new Set(watch.snapshot ?? []);
    const now = new Set(events);
    for (const line of events) if (!before.has(line)) lines.push(`Calendar change: ${plainEvent(line)}`);
    for (const line of watch.snapshot ?? []) if (!now.has(line)) lines.push(`Removed from the calendar: ${plainEvent(line)}`);
  }
  return { watch: { ...watch, snapshot: events, seen: [], primed: true }, lines: lines.slice(0, 20) };
}

/** An event line as the person reads it: its time and title, without the internal id. */
export const plainEvent = (line: string): string => line.replace(/\s*\(id [^)]*\)/, '').trim();

/** Dispatches the sources handled here. Mail and whole-page watches stay in watches.ts. */
export async function checkOtherSource(ticId: string, watch: Watch, deps: SourceDeps, now: number): Promise<SourceCheck | undefined> {
  const source = watch.source;
  switch (source.kind) {
    case 'folder': return checkFolder(watch, source, now);
    case 'number': return checkNumber(watch, source, deps);
    case 'calendar': return checkCalendar(ticId, watch, source, deps);
    case 'page': return source.partFrom || source.partTo ? checkPagePart(watch, source, deps) : undefined;
    default: return undefined;
  }
}

/** The one message after three failed checks in a row, said once until a check works again. */
export function failureLine(watch: Watch): string {
  return `“${watch.title}” could not be checked ${watch.failures} times in a row: ${watch.error ?? 'unknown error'}. Tic will keep trying less often.`;
}

/** What a watch looks at, in the person's words, for the list and the reply. */
export function describeSource(source: WatchSource): string {
  switch (source.kind) {
    case 'page': return `${source.url}${source.partFrom ? ` (the part from “${source.partFrom}”)` : ''}`;
    case 'number': return `the “${source.label}” number on ${source.url}${source.below !== undefined ? `, tell you when it goes below ${source.below}` : ''}${source.above !== undefined ? `, tell you when it goes above ${source.above}` : ''}`;
    case 'folder': return `new or changed files in ${source.path}${source.groups?.length ? ` (${source.groups.join(', ')})` : ''}`;
    case 'calendar': return `calendar changes in the next ${source.days} days`;
    case 'mail': return `mail${source.sender ? ` from ${source.sender}` : ''}${source.subject ? ` about ${source.subject}` : ''}`;
  }
}
