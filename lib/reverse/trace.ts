import { redactSecretText } from '@/lib/security/secrets';
import { DEFAULT_LIMITS, type ReadLimits } from './limits';
import { isLibraryPath } from './limits';
import { formattedJs } from './format';
import { ReverseRefusal, type Fact } from './scan';
import { sourcesOf, type TargetRecord } from './target';

const TEXT_EXT = /\.(c|m)?jsx?$|\.tsx?$|\.json$|\.html?$|\.css$|\.md$|\.txt$|\.ya?ml$|\.xml$|\.map$|\.svg$|\.sh$|\.py$|\.swift$|\.kt$|\.java$|\.go$|\.rs$|\.rb$|\.php$|\.plist$/i;
/** Source maps repeat the code they map, so they are not searched. */
const NOT_SEARCHED = /\.map$/i;
/** Hits shown per file, and in all. The rest are counted, not listed. */
export const TRACE_PER_FILE = 3;
export const TRACE_TOTAL = 30;
const LINE_WIDTH = 160;

export interface TraceShown {
  fact: Fact;
  /** The matching line, cut to about 160 characters around the hit. */
  text: string;
}

export interface TraceResult {
  term: string;
  totalHits: number;
  /** Every file with hits, app code first, with how many hits it has. */
  filesWithHits: Array<{ file: string; hits: number; library: boolean; dictionary: boolean }>;
  shown: TraceShown[];
  filesRead: number;
  truncated: boolean;
}

/** "a|b" is how a model writes "either". Finds the next place any of them starts, and which. */
function finder(term: string): (folded: string, from: number) => { at: number; length: number } | null {
  const either = term.toLowerCase().split('|').map((part) => part.trim()).filter(Boolean);
  const needles = either.length > 1 ? either : [term.toLowerCase()];
  return (folded, from) => {
    let best: { at: number; length: number } | null = null;
    for (const needle of needles) {
      const at = folded.indexOf(needle, from);
      if (at >= 0 && (!best || at < best.at)) best = { at, length: needle.length };
    }
    return best;
  };
}

/** Cuts a line to about 160 characters around the match, marking the cuts with an ellipsis. */
export function cutAround(line: string, index: number, length: number, width = LINE_WIDTH): string {
  if (line.length <= width) return line;
  let start = Math.max(0, index + Math.floor(length / 2) - Math.floor(width / 2));
  const end = Math.min(line.length, start + width);
  start = Math.max(0, end - width);
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

/** A key, then its text in the same kind of quote: the text may hold the other quotes ("can't"). */
const KEY_TEXT_PAIR = /(["'`])[\w.\- ]{1,120}\1\s*:\s*(["'`])(?:(?!\2)[^\n\\]|\\.){0,300}\2/g;

/** The key and text pairs on a line, as [start, end) offsets. */
function textPairs(line: string): Array<[number, number]> {
  return [...line.matchAll(KEY_TEXT_PAIR)].map((match) => [match.index ?? 0, (match.index ?? 0) + match[0].length]);
}

/**
 * A dictionary of texts (translations, labels): key and text pairs fill most of the file. Judged by that shape,
 * never by the file's name.
 */
export function isDictionary(text: string): boolean {
  let pairs = 0;
  let covered = 0;
  for (const match of text.matchAll(KEY_TEXT_PAIR)) {
    pairs += 1;
    covered += match[0].length;
  }
  return pairs >= 20 && covered * 2 >= text.length;
}

/**
 * Where a term appears in the target's text files. App code is searched first; a file shows at most three hits
 * and the whole answer at most thirty, with the count of hits not shown for each file. Credential lines are
 * marked, never shown.
 */
export function traceTerm(record: TargetRecord, term: string, limits: ReadLimits = DEFAULT_LIMITS): TraceResult {
  const find = finder(term);
  const parts = sourcesOf(record, limits);
  const perFile: Array<{ file: string; library: boolean; dictionary: boolean; hits: number; first: TraceShown[] }> = [];
  let filesRead = 0;
  let bytes = 0;
  let truncated = false;
  for (const { prefix, source } of parts) {
    try {
      const entries = source.entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => entry.type === 'file' && !entry.skip && TEXT_EXT.test(entry.path) && !NOT_SEARCHED.test(entry.path) && entry.size <= limits.maxFileBytes)
        .sort((a, b) => Number(isLibraryPath(a.entry.path)) - Number(isLibraryPath(b.entry.path)) || a.index - b.index)
        .map((item) => item.entry);
      for (const entry of entries) {
        if (bytes + entry.size > limits.maxRunBytes) {
          truncated = true;
          break;
        }
        const where = `${prefix}${entry.path}`;
        const text = source.read(entry.path, limits.maxFileBytes).toString('utf8');
        bytes += entry.size;
        filesRead += 1;
        const lines = text.split('\n');
        const whole = isDictionary(text);
        let hits = 0;
        let textHits = 0;
        const candidates: Array<{ lineNo: number; line: string; index: number; length: number; inText: boolean }> = [];
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? '';
          const folded = line.toLowerCase();
          // Every place on the line: shipped code is often one line long, so a line is not one hit.
          let pairs: Array<[number, number]> | null = null;
          for (let hit = find(folded, 0), lastShown = -1_000; hit; hit = find(folded, hit.at + hit.length)) {
            const index = hit.at;
            hits += 1;
            // A place inside a key and text pair is a translation, not code; it is shown after the code places.
            pairs ??= textPairs(line);
            const inText = pairs.some(([from, to]) => index >= from && index < to);
            if (inText) textHits += 1;
            if (index - lastShown < 160) continue;
            lastShown = index;
            candidates.push({ lineNo: i + 1, line, index, length: hit.length, inText });
          }
        }
        // Code places first (stable, so file order holds), then up to TRACE_PER_FILE of them.
        const first: TraceShown[] = candidates
          .sort((a, b) => Number(a.inText) - Number(b.inText))
          .slice(0, TRACE_PER_FILE)
          .map((c) => {
            const cut = cutAround(c.line, c.index, c.length);
            const shown = redactSecretText(cut) === cut ? cut : '[credential-like text, not shown]';
            return { fact: { kind: 'trace', where: `${where}:${c.lineNo}`, quote: shown, key: term, value: term, how: `trace: "${term}" in text` }, text: shown };
          });
        // A bundle whose hits are mostly translations is a dictionary too, whatever its name.
        const dictionary = whole || textHits * 2 > hits;
        if (hits > 0) perFile.push({ file: where, library: isLibraryPath(entry.path), dictionary, hits, first });
      }
    } catch (error) {
      if (!(error instanceof ReverseRefusal)) throw error;
    } finally {
      source.close();
    }
  }
  // App code first, then libraries and dictionaries: a word used once in each of sixty translation files says little about the code.
  perFile.sort((a, b) => Number(a.library) - Number(b.library) || Number(a.dictionary) - Number(b.dictionary) || b.hits - a.hits);
  const shown: TraceShown[] = [];
  for (const file of perFile) {
    for (const hit of file.first) {
      if (shown.length >= TRACE_TOTAL) break;
      shown.push(hit);
    }
  }
  const totalHits = perFile.reduce((sum, file) => sum + file.hits, 0);
  if (totalHits === 0 && term.trim() === '') throw new ReverseRefusal('the term is empty');
  return {
    term,
    totalHits,
    filesWithHits: perFile.map(({ file, hits, library, dictionary }) => ({ file, hits, library, dictionary })),
    shown,
    filesRead,
    truncated,
  };
}

export function checkTerm(term: string): void {
  if (!term.trim() || term.length > 200) throw new ReverseRefusal('the term must be 1 to 200 characters');
}

/** Characters one read shows. */
export const READ_WINDOW = 6_000;
/** A formatted script section: at most this many lines, each cut to this many characters. */
const SCRIPT_LINES = 80;
const SCRIPT_LINE_WIDTH = 200;
/** Lines shown above a place where `near` occurs, and the gap before the next place is offered. */
const SCRIPT_LEAD = 10;
const SCRIPT_STEP = 40;
const SCRIPT_FILE = /\.[cm]?jsx?$/i;

/** Where one section of a formatted script starts and ends: at most SCRIPT_LINES lines and READ_WINDOW characters. */
function sectionEnd(lines: string[], start: number): number {
  let chars = 0;
  let end = start;
  while (end < lines.length && end - start < SCRIPT_LINES) {
    const cost = Math.min(lines[end]!.length, SCRIPT_LINE_WIDTH) + 1;
    if (end > start && chars + cost > READ_WINDOW) break;
    chars += cost;
    end += 1;
  }
  return Math.max(end, start + 1);
}

/** The section of a formatted script from `start`, as numbered-by-position lines cut to the line width. */
function scriptSection(lines: string[], start: number, end: number, hit?: { line: number; at: number; length: number; lineAt: number }): string {
  return lines
    .slice(start, end)
    .map((line, i) => {
      const at = start + i;
      // Two characters are left for the ellipses a cut adds, so a cut line is never wider than the limit.
      if (hit && at === hit.line) return cutAround(line, hit.at - hit.lineAt, hit.length, SCRIPT_LINE_WIDTH - 2);
      return line.length > SCRIPT_LINE_WIDTH ? `${line.slice(0, SCRIPT_LINE_WIDTH - 1)}…` : line;
    })
    .join('\n');
}

export interface ReadPart {
  fact: Fact;
  text: string;
  /** Which part of the file, or which place where `near` occurs, and how many there are. */
  page: number;
  pages: number;
  chars: number;
}

/**
 * A section of one text file inside the target: the page asked for, or the text around the page-th place where `near`
 * occurs. Files the reader protects are never opened, and credential-like text is masked.
 */
export function readPart(record: TargetRecord, input: { file: string; near?: string; page?: number }, limits: ReadLimits = DEFAULT_LIMITS): ReadPart {
  const wanted = input.file.trim().replace(/^\.\//, '').replace(/:\d+$/, '');
  const parts = sourcesOf(record, limits);
  try {
    for (const { prefix, source } of parts) {
      const entry = source.entries.find((item) => item.type === 'file' && `${prefix}${item.path}` === wanted);
      if (!entry) continue;
      if (entry.skip) throw new ReverseRefusal(`${wanted} is not read: ${entry.skip}`);
      if (!TEXT_EXT.test(entry.path)) throw new ReverseRefusal(`${wanted} is not a text file this reads.`);
      if (entry.size > limits.maxFileBytes) throw new ReverseRefusal(`${wanted} is larger than the limit for one file.`);
      if (SCRIPT_FILE.test(entry.path)) return readScriptPart(source.read(entry.path, limits.maxFileBytes).toString('utf8'), wanted, input);
      // Masked before it is cut: half a credential at the edge of a section would not look like one.
      const text = redactSecretText(source.read(entry.path, limits.maxFileBytes).toString('utf8'));
      const near = input.near;
      const starts: number[] = [];
      if (near) {
        const folded = text.toLowerCase();
        const find = finder(near);
        // One place for each window: hits a window already shows are not offered again.
        for (let hit = find(folded, 0); hit; hit = find(folded, hit.at + READ_WINDOW / 2)) starts.push(Math.max(0, hit.at - READ_WINDOW / 2));
        if (!starts.length) throw new ReverseRefusal(`"${input.near}" does not appear in ${wanted}.`);
      } else {
        for (let at = 0; at < Math.max(1, text.length); at += READ_WINDOW) starts.push(at);
      }
      const page = Math.min(starts.length, Math.max(1, Math.floor(input.page ?? 1)));
      const start = starts[page - 1]!;
      const shown = text.slice(start, start + READ_WINDOW);
      const line = text.slice(0, start).split('\n').length;
      return {
        fact: { kind: 'text', where: `${wanted}:${line}`, quote: shown, key: `${wanted}@${start}`, value: '', how: 'read of the file' },
        text: shown,
        page,
        pages: starts.length,
        chars: text.length,
      };
    }
    throw new ReverseRefusal(`no file "${wanted}" in this target. Use a path as reverse_inspect or reverse_trace shows it.`);
  } finally {
    for (const { source } of parts) source.close();
  }
}

/**
 * A minified script read as lines: formatted once (see format.ts), then paged by formatted line. `near` centres a
 * section on the statement where it occurs; without it, the pages follow the file from its start.
 */
function readScriptPart(raw: string, wanted: string, input: { near?: string; page?: number }): ReadPart {
  const lines = formattedJs(raw).split('\n');
  const starts: Array<{ start: number; hit?: { line: number; at: number; length: number; lineAt: number } }> = [];
  if (input.near) {
    const folded = lines.join('\n').toLowerCase();
    const lineStarts: number[] = [];
    let offset = 0;
    for (const line of lines) {
      lineStarts.push(offset);
      offset += line.length + 1;
    }
    const lineOf = (at: number): number => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if ((lineStarts[mid] ?? 0) <= at) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const find = finder(input.near);
    let last = { line: -Infinity, at: -Infinity };
    for (let hit = find(folded, 0); hit; hit = find(folded, hit.at + hit.length)) {
      const line = lineOf(hit.at);
      // Two places on one long minified line each get a section, as long as they are a line width apart.
      const same = line === last.line && hit.at - last.at >= SCRIPT_LINE_WIDTH;
      if (!same && line < last.line + SCRIPT_STEP) continue;
      last = { line, at: hit.at };
      starts.push({ start: Math.max(0, line - SCRIPT_LEAD), hit: { line, at: hit.at, length: hit.length, lineAt: lineStarts[line] ?? 0 } });
    }
    if (!starts.length) throw new ReverseRefusal(`"${input.near}" does not appear in ${wanted}.`);
  } else {
    for (let at = 0; at < lines.length; at = sectionEnd(lines, at)) starts.push({ start: at });
  }
  const page = Math.min(starts.length, Math.max(1, Math.floor(input.page ?? 1)));
  const chosen = starts[page - 1]!;
  const end = sectionEnd(lines, chosen.start);
  const shown = scriptSection(lines, chosen.start, end, chosen.hit);
  return {
    fact: { kind: 'text', where: `${wanted}:${chosen.start + 1}`, quote: shown, key: `${wanted}@${chosen.start}`, value: '', how: 'read of the file, one statement per line' },
    text: shown,
    page,
    pages: starts.length,
    chars: lines.reduce((sum, line) => sum + line.length + 1, 0),
  };
}
