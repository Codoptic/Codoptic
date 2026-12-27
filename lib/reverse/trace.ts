import { redactSecretText } from '@/lib/security/secrets';
import { DEFAULT_LIMITS, type ReadLimits } from './limits';
import { isLibraryPath } from './limits';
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
  filesWithHits: Array<{ file: string; hits: number; library: boolean }>;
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
export function cutAround(line: string, index: number, length: number): string {
  if (line.length <= LINE_WIDTH) return line;
  let start = Math.max(0, index + Math.floor(length / 2) - Math.floor(LINE_WIDTH / 2));
  const end = Math.min(line.length, start + LINE_WIDTH);
  start = Math.max(0, end - LINE_WIDTH);
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

/**
 * Where a term appears in the target's text files. App code is searched first; a file shows at most three hits
 * and the whole answer at most thirty, with the count of hits not shown for each file. Credential lines are
 * marked, never shown.
 */
export function traceTerm(record: TargetRecord, term: string, limits: ReadLimits = DEFAULT_LIMITS): TraceResult {
  const find = finder(term);
  const parts = sourcesOf(record, limits);
  const perFile: Array<{ file: string; library: boolean; hits: number; first: TraceShown[] }> = [];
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
        let hits = 0;
        const first: TraceShown[] = [];
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? '';
          const folded = line.toLowerCase();
          // Every place on the line: shipped code is often one line long, so a line is not one hit.
          for (let hit = find(folded, 0), lastShown = -1_000; hit; hit = find(folded, hit.at + hit.length)) {
            const index = hit.at;
            hits += 1;
            if (first.length >= TRACE_PER_FILE || index - lastShown < 160) continue;
            lastShown = index;
            const cut = cutAround(line, index, hit.length);
            const shown = redactSecretText(cut) === cut ? cut : '[credential-like text, not shown]';
            first.push({
              fact: { kind: 'trace', where: `${where}:${i + 1}`, quote: shown, key: term, value: term, how: `trace: "${term}" in text` },
              text: shown,
            });
          }
        }
        if (hits > 0) perFile.push({ file: where, library: isLibraryPath(entry.path), hits, first });
      }
    } catch (error) {
      if (!(error instanceof ReverseRefusal)) throw error;
    } finally {
      source.close();
    }
  }
  // Most hits first, app code before libraries: a word used once in each of sixty translation files says little about the code.
  perFile.sort((a, b) => Number(a.library) - Number(b.library) || b.hits - a.hits);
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
    filesWithHits: perFile.map(({ file, hits, library }) => ({ file, hits, library })),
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
