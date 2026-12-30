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
const MAX_SEEN = 500;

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

/** Names of files in one folder that are new, or changed, since the last check. The first check only learns what is there. */
export async function checkFolder(watch: Watch, source: FolderSource): Promise<SourceCheck> {
  const refused = await guardFolder(source.path);
  if (refused) throw new Error(refused);
  const entries = await readdir(source.path, { withFileTypes: true });
  const now = new Set<string>();
  const lines: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(source.path, entry.name);
    const info = await lstat(full).catch(() => null);
    // Links, folders, and cloud placeholders (zero bytes here) are never reported as new files.
    if (!info || info.isSymbolicLink() || !info.isFile() || info.size === 0) continue;
    const kind = groupOf(entry.name);
    if (source.groups?.length && (!kind || !source.groups.includes(kind))) continue;
    const key = `${entry.name}|${info.size}|${Math.round(info.mtimeMs)}`;
    now.add(sha(key));
    if (watch.primed && !watch.seen.includes(sha(key))) {
      lines.push(`New or changed file in ${path.basename(source.path)}: ${entry.name}${kind ? ` (${kind})` : ''}`);
    }
  }
  return { watch: { ...watch, seen: [...now].slice(-MAX_SEEN), primed: true }, lines };
}

/** Parses a price or number as the page wrote it: "$1,299.00", "1.299,00 €", "AUD 1 299", "12". */
export function parseNumber(raw: string): number | undefined {
  const digits = raw.replace(/[^\d.,\s-]/g, '').trim().replace(/\s+/g, '');
  if (!/\d/.test(digits)) return undefined;
  const lastDot = digits.lastIndexOf('.');
  const lastComma = digits.lastIndexOf(',');
  let normal = digits;
  if (lastDot >= 0 && lastComma >= 0) {
    // The later separator is the decimal point; the other one groups thousands.
    normal = lastDot > lastComma ? digits.replace(/,/g, '') : digits.replace(/\./g, '').replace(',', '.');
  } else if (lastComma >= 0) {
    const after = digits.length - lastComma - 1;
    normal = after === 2 && digits.split(',').length === 2 ? digits.replace(',', '.') : digits.replace(/,/g, '');
  } else if (lastDot >= 0) {
    const groups = digits.split('.');
    normal = groups.length > 2 || (groups[1]?.length === 3 && groups.length === 2) ? digits.replace(/\./g, '') : digits;
  }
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

/** A price or number on a page. Only a real change is reported; a format change is a failed check, never a wrong value. */
export async function checkNumber(watch: Watch, source: NumberSource, deps: SourceDeps): Promise<SourceCheck> {
  const page = await deps.fetchPage(source.url);
  const raw = numberAfter(page.text, source.label);
  const value = parseNumber(raw);
  if (value === undefined) throw new Error(`Could not read the number “${raw}” next to “${source.label}”.`);
  const shown = raw.trim();
  const next: Watch = { ...watch, lastValue: String(value), primed: true };
  if (!watch.primed || watch.lastValue === undefined || Number(watch.lastValue) === value) return { watch: next, lines: [] };
  return { watch: next, lines: [`${source.label} changed from ${watch.lastValue} to ${shown} on ${source.url}`] };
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

/** Calendar events in the next days. A new, changed or removed event is reported once. */
export async function checkCalendar(ticId: string, watch: Watch, source: CalendarSource, deps: SourceDeps): Promise<SourceCheck> {
  if (!deps.calendar) throw new Error('Calendar is not connected, so this watch cannot look.');
  const events = await deps.calendar(ticId, source.days);
  const now = new Set(events.map((line) => sha(line)));
  const lines: string[] = [];
  if (watch.primed) {
    for (const line of events) if (!watch.seen.includes(sha(line))) lines.push(`Calendar change: ${line}`);
    for (const old of watch.seen) if (!now.has(old)) lines.push('An event that was in the calendar is no longer there.');
  }
  return { watch: { ...watch, seen: [...now].slice(-MAX_SEEN), primed: true }, lines: lines.slice(0, 20) };
}

/** Dispatches the sources handled here. Mail and whole-page watches stay in watches.ts. */
export async function checkOtherSource(ticId: string, watch: Watch, deps: SourceDeps): Promise<SourceCheck | undefined> {
  const source = watch.source;
  switch (source.kind) {
    case 'folder': return checkFolder(watch, source);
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
    case 'number': return `the “${source.label}” number on ${source.url}`;
    case 'folder': return `new or changed files in ${source.path}${source.groups?.length ? ` (${source.groups.join(', ')})` : ''}`;
    case 'calendar': return `calendar changes in the next ${source.days} days`;
    case 'mail': return `mail${source.sender ? ` from ${source.sender}` : ''}${source.subject ? ` about ${source.subject}` : ''}`;
  }
}
