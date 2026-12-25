import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { createHash } from 'node:crypto';
import { isScriptPath, scriptSyntaxIssues } from './tsSyntax';

export interface EditBlock {
  path: string;
  search: string;
  replace: string;
  reason: string;
  /** Replace every occurrence of search instead of requiring exactly one (Claude Code's replace_all). */
  replaceAll?: boolean;
}

export interface EditBlockPreview {
  path: string;
  beforeContent: string;
  afterContent: string;
  beforeExists: boolean;
  explanation: string;
  unifiedDiff: string;
  beforeHash: string;
  afterHash: string;
  /** What was applied differently from the SEARCH text the model sent (a near match), for the tool result. */
  notes?: string[];
}

export interface EditBlockDiagnostic {
  path: string;
  code:
    | 'EMPTY_SEARCH'
    | 'SEARCH_NOT_FOUND'
    | 'SEARCH_NOT_UNIQUE'
    | 'INVALID_PATH'
    | 'SYNTAX_ERROR';
  message: string;
  line?: number;
  column?: number;
}

export type EditBlockResult =
  | { ok: true; previews: EditBlockPreview[] }
  | { ok: false; diagnostics: EditBlockDiagnostic[] };

export interface EditBlockApplyOptions {
  fileExists?: boolean;
}

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function normalizeWs(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

function leadingWs(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? '';
}

/** Common leading whitespace of the non-blank lines. */
function commonIndent(lines: string[]): string {
  const indents = lines.filter((line) => line.trim()).map(leadingWs);
  if (!indents.length) return '';
  let prefix = indents[0]!;
  for (const indent of indents.slice(1)) {
    while (prefix && !indent.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

/** One-to-one fold of typographic characters models substitute for ASCII ones. */
export function foldUnicode(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002\u2003\u2009\u200A\u202F\u205F\u3000]/g, ' ');
}

export interface FuzzyMatch {
  /** The exact text in the file that the SEARCH block stands for. */
  slice: string;
  /** Which tier matched, for diagnostics. */
  tier: 'unicode' | 'trailing-whitespace' | 'indentation' | 'whitespace';
  /** Re-indent REPLACE from this prefix to `toIndent` (indentation tier only). */
  fromIndent?: string;
  toIndent?: string;
}

/**
 * Fallback cascade when SEARCH does not match exactly (the Aider and Claude Code pattern): ignore
 * trailing whitespace, then indentation, then all whitespace runs. Each tier must find exactly one
 * window; an ambiguous loose match is refused rather than guessed, so a fuzzy match can never edit
 * the wrong one of two similar blocks.
 */
export function findFuzzySearch(haystack: string, needle: string): FuzzyMatch | null {
  // Tier 0 (OpenCode pattern): models routinely turn straight quotes into curly ones, hyphens into
  // dashes and spaces into NBSP. The mapping is one character to one character, so an offset in
  // the normalised text is the same offset in the file.
  const foldedNeedle = foldUnicode(needle.replace(/\r\n/g, '\n')).replace(/\n+$/, '');
  if (foldedNeedle.trim()) {
    // Fold character by character over text without CR before LF (CG-6), keeping an index map back to the
    // file. Each fold replaces one code unit with one, so a match in the folded text maps to the same span.
    const map: number[] = [];
    let folded = '';
    for (let i = 0; i < haystack.length; i += 1) {
      if (haystack[i] === '\r' && haystack[i + 1] === '\n') continue;
      folded += foldUnicode(haystack[i]!);
      map.push(i);
    }
    const first = folded.indexOf(foldedNeedle);
    if (first >= 0 && folded.indexOf(foldedNeedle, first + 1) < 0) {
      const start = map[first]!;
      const end = map[first + foldedNeedle.length - 1]! + 1;
      return { slice: haystack.slice(start, end), tier: 'unicode' };
    }
  }
  const lines = haystack.split('\n');
  const needleLines = needle.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  if (!needleLines.some((line) => line.trim()) || needleLines.length > lines.length) return null;
  const window = (index: number) => lines.slice(index, index + needleLines.length);
  const unique = (matches: (line: string[]) => boolean): number | null => {
    let found: number | null = null;
    for (let index = 0; index <= lines.length - needleLines.length; index += 1) {
      if (!matches(window(index))) continue;
      if (found !== null) return -1;
      found = index;
    }
    return found;
  };
  const rstrip = (line: string) => line.replace(/[ \t\r]+$/, '');

  const trailing = unique((slice) => slice.every((line, i) => rstrip(line) === rstrip(needleLines[i]!)));
  if (trailing === -1) return null;
  if (trailing !== null) return { slice: window(trailing).join('\n'), tier: 'trailing-whitespace' };

  const needleIndent = commonIndent(needleLines);
  const dedent = (line: string, indent: string) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart());
  const indentation = unique((slice) => {
    const sliceIndent = commonIndent(slice);
    return slice.every((line, i) => rstrip(dedent(line, sliceIndent)) === rstrip(dedent(needleLines[i]!, needleIndent)));
  });
  if (indentation === -1) return null;
  if (indentation !== null) {
    const slice = window(indentation);
    return { slice: slice.join('\n'), tier: 'indentation', fromIndent: needleIndent, toIndent: commonIndent(slice) };
  }

  // Leading indentation must match in depth (CG-8): tabs count as four columns, so a tab SEARCH still matches
  // a space-indented file, but a block at a different depth does not. Only runs inside a line collapse.
  const keyOf = (line: string) => {
    const body = line.slice(leadingWs(line).length).replace(/[ \t\r]+/g, ' ').trim();
    return body ? leadingWs(line).replace(/\t/g, '    ') + body : '';
  };
  const neededKeys = needleLines.map(keyOf);
  const whitespace = unique((slice) => slice.every((line, i) => keyOf(line) === neededKeys[i]));
  if (whitespace === null || whitespace === -1) return null;
  return { slice: window(whitespace).join('\n'), tier: 'whitespace' };
}

/** The indent unit a file uses: a tab, or the smallest step of leading spaces (default two). */
function indentUnit(content: string): string {
  const lines = content.split(/\r?\n/).filter((line) => /^[\t ]+\S/.test(line));
  if (lines.filter((line) => line.startsWith('\t')).length > lines.length / 2) return '\t';
  return ' '.repeat(spaceWidth(content));
}

/** The smallest step of leading spaces in the file (two when it has none). */
function spaceWidth(content: string): number {
  const widths = content.split(/\r?\n/).map((line) => (/^ +\S/.test(line) ? (line.match(/^ +/)?.[0].length ?? 0) : 0)).filter((width) => width > 0);
  return widths.length ? Math.min(...widths) : 2;
}

/**
 * Lines the edit leaves unchanged keep the file's own characters (CG-4). The replacement is compared with
 * the matched text line by line on folded characters; an equal line takes the original text.
 */
function keepUnchangedTypography(replacement: string, matched: string): string {
  const original = matched.split('\n');
  const edited = replacement.split('\n');
  if (original.length * edited.length > 250_000) return replacement;
  const key = (line: string) => foldUnicode(line.replace(/\r$/, ''));
  const o = original.map(key);
  const e = edited.map(key);
  const table: number[][] = Array.from({ length: o.length + 1 }, () => new Array<number>(e.length + 1).fill(0));
  for (let i = o.length - 1; i >= 0; i -= 1)
    for (let j = e.length - 1; j >= 0; j -= 1)
      table[i]![j] = o[i] === e[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < o.length && j < e.length) {
    if (o[i] === e[j]) {
      out.push(original[i]!.replace(/\r$/, '') + (edited[j]!.endsWith('\r') ? '\r' : ''));
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
    else {
      out.push(edited[j]!);
      j += 1;
    }
  }
  while (j < e.length) out.push(edited[j++]!);
  return out.join('\n');
}

/** True when the line ending that closes the matched text is CRLF (CG-10), so a mixed file keeps each region's style. */
function regionIsCrlf(content: string, search: string): boolean {
  if (search.includes('\r\n')) return true;
  const at = content.indexOf(search);
  if (at < 0) return false;
  const eol = content.indexOf('\n', at + search.length);
  if (eol < 0) return content.includes('\r\n');
  return content[eol - 1] === '\r';
}

/** Rewrite the replacement's leading tabs or spaces in the style of the matched region. */
function matchIndentStyle(replacement: string, matched: string, file: string): string {
  const usesTabs = /^\t/m.test(matched);
  const usesSpaces = /^ +\S/m.test(matched);
  if (usesSpaces && !usesTabs && /^\t/m.test(replacement)) {
    const unit = indentUnit(file);
    return replacement.replace(/^\t+/gm, (tabs) => unit.repeat(tabs.length));
  }
  if (usesTabs && !usesSpaces && /^ +\S/m.test(replacement)) {
    const unit = spaceWidth(file);
    return replacement.replace(/^ +/gm, (spaces) => '\t'.repeat(Math.floor(spaces.length / unit)) + ' '.repeat(spaces.length % unit));
  }
  return replacement;
}

function reindent(text: string, fromIndent: string, toIndent: string): string {
  if (fromIndent === toIndent) return text;
  return text
    .split('\n')
    .map((line) => (!line.trim() ? line : line.startsWith(fromIndent) ? toIndent + line.slice(fromIndent.length) : line))
    .join('\n');
}

/** Line-array similarity in [0, 1]: 2 * LCS / (a + b), on trimmed lines (difflib's ratio, line-wise). */
export function lineSimilarity(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = a[i - 1] === b[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, current[j - 1]!);
    }
    previous = current;
  }
  return (2 * previous[b.length]!) / (a.length + b.length);
}

/** A window of the file that is nearly the SEARCH text: a typo, or one word off in a line. */
export interface NearMatch {
  slice: string;
  startLine: number;
  ratio: number;
  /** Up to three lines where the file and SEARCH differ, quoted for the model. */
  differences: string[];
}

// Very high on average and on every line: one good line cannot carry a renamed one (a changed name is a different edit).
const NEAR_MIN_RATIO = 0.92;
const NEAR_MIN_LINE = 0.85;
const NEAR_RUNNER_UP = 0.75;
const NEAR_MAX_LINE_CHARS = 160;

/** Edit distance between two lines, as a share of the longer one (1 is equal). Long lines count as no match. */
export function charSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (!longest) return 1;
  if (longest > NEAR_MAX_LINE_CHARS) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return 1 - previous[b.length]! / longest;
}

/**
 * The one place in the file that is nearly the SEARCH text, when no exact or loose match exists. It applies only when
 * that place is very close on every line, and no other place is close: a near match between two similar blocks is
 * refused rather than guessed.
 */
export function findNearMatch(haystack: string, needle: string): NearMatch | null {
  const needleLines = needle.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const lines = haystack.split('\n');
  // Too little text to tell a near match from a coincidence (a lone brace).
  if (needleLines.join('').replace(/\s+/g, '').length < 12) return null;
  if (needleLines.length > 40 || lines.length * needleLines.length > 20_000) return null;
  const count = needleLines.length;
  const scored: Array<{ start: number; ratio: number; weakest: number }> = [];
  for (let start = 0; start + count <= lines.length; start += 1) {
    let total = 0;
    let weakest = 1;
    for (let i = 0; i < count; i += 1) {
      const score = charSimilarity(needleLines[i]!.replace(/[ \t\r]+$/, ''), lines[start + i]!.replace(/[ \t\r]+$/, ''));
      total += score;
      weakest = Math.min(weakest, score);
    }
    const ratio = total / count;
    if (ratio >= NEAR_RUNNER_UP - 0.2) scored.push({ start, ratio, weakest });
  }
  const best = scored.reduce<(typeof scored)[number] | undefined>((top, item) => (!top || item.ratio > top.ratio ? item : top), undefined);
  if (!best || best.ratio < NEAR_MIN_RATIO || best.weakest < NEAR_MIN_LINE) return null;
  // Another place that overlaps the best window is the same place, not a rival.
  const rival = scored.filter((item) => Math.abs(item.start - best.start) >= count).reduce((top, item) => Math.max(top, item.ratio), 0);
  if (rival >= NEAR_RUNNER_UP) return null;
  const window = lines.slice(best.start, best.start + count).map((line) => line.replace(/\r$/, ''));
  const differences: string[] = [];
  for (let i = 0; i < count && differences.length < 3; i += 1) {
    if (window[i]!.replace(/[ \t]+$/, '') === needleLines[i]!.replace(/[ \t\r]+$/, '')) continue;
    differences.push(`file line ${best.start + i + 1} has ${JSON.stringify(window[i]!.trim())}, SEARCH has ${JSON.stringify(needleLines[i]!.trim())}`);
  }
  return { slice: window.join('\n').replace(/\r$/, ''), startLine: best.start + 1, ratio: best.ratio, differences };
}

export interface SimilarSpan {
  startLine: number;
  endLine: number;
  ratio: number;
  /** The span with up to CONTEXT lines either side, numbered. */
  excerpt: string;
}

const SIMILAR_THRESHOLD = 0.6;
const SIMILAR_CONTEXT = 5;
const SIMILAR_MAX_NEEDLE_LINES = 80;

/**
 * Aider's "Did you mean" lookup: the window of the file most like the SEARCH block (line ratio of
 * at least 0.6), shown with surrounding lines. Candidate windows come from lines the two share, so
 * a large file is not scanned window by window.
 */
export function findSimilarSpan(haystack: string, needle: string): SimilarSpan | null {
  const lines = haystack.split('\n');
  const needleLines = needle.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n').slice(0, SIMILAR_MAX_NEEDLE_LINES);
  const trimmedNeedle = needleLines.map((line) => line.trim());
  if (!trimmedNeedle.some((line) => line.length > 2)) return null;
  const trimmedLines = lines.map((line) => line.trim());
  const byText = new Map<string, number[]>();
  trimmedLines.forEach((line, index) => {
    if (line.length > 2) byText.set(line, [...(byText.get(line) ?? []), index]);
  });
  const starts = new Set<number>();
  trimmedNeedle.forEach((line, offset) => {
    for (const hit of byText.get(line) ?? []) {
      const start = hit - offset;
      starts.add(Math.max(0, start));
      if (starts.size > 400) return;
    }
  });
  let best: { start: number; length: number; ratio: number } | null = null;
  for (const start of starts) {
    for (const length of new Set([trimmedNeedle.length, Math.max(1, trimmedNeedle.length - 1), trimmedNeedle.length + 1])) {
      if (start + length > lines.length) continue;
      const ratio = lineSimilarity(trimmedNeedle, trimmedLines.slice(start, start + length));
      if (!best || ratio > best.ratio) best = { start, length, ratio };
    }
  }
  if (!best || best.ratio < SIMILAR_THRESHOLD) return null;
  const from = Math.max(0, best.start - SIMILAR_CONTEXT);
  const to = Math.min(lines.length, best.start + best.length + SIMILAR_CONTEXT);
  // The matched lines are shown whole: the hint says to copy them exactly, and a long line cut with "…" (a regex, a
  // data table) could never match. Only the context lines around them are shortened.
  const excerpt = lines
    .slice(from, to)
    .map((line, i) => {
      const index = from + i;
      const inSpan = index >= best.start && index < best.start + best.length;
      const shown = !inSpan && line.length > 220 ? `${line.slice(0, 220)}…` : line.length > 4_000 ? `${line.slice(0, 4_000)}…` : line;
      return `${String(index + 1).padStart(5)}| ${shown}`;
    })
    .join('\n');
  return { startLine: best.start + 1, endLine: best.start + best.length, ratio: best.ratio, excerpt };
}

function lineNumbersOf(haystack: string, needle: string, limit = 6): number[] {
  const out: number[] = [];
  let index = haystack.indexOf(needle);
  while (index >= 0 && out.length < limit) {
    out.push(lineForIndex(haystack, index));
    index = haystack.indexOf(needle, index + Math.max(1, needle.length));
  }
  return out;
}

function closestLineSnippet(haystack: string, needle: string): string {
  const first = needle.replace(/\r\n/g, '\n').split('\n').find((line) => line.trim()) ?? '';
  if (!first) return '';
  const hit = haystack.split('\n').find((line) => line.includes(first.trim().slice(0, 40)));
  return hit ? hit.slice(0, 200) : '';
}

/** Source languages where the text \uXXXX inside a string or regex means the same character as the raw one. */
const UNICODE_ESCAPE_SOURCE = /\.(m?[jt]sx?|c[jt]s|json|jsonc|py|java|kt|kts|go|cs)$/i;
/** C0 control characters a model never means to write raw (tab, newline, form feed and carriage return excepted). */
const RAW_CONTROL = /[\u0000-\u0008\u000b\u000e-\u001f]/;

/**
 * A "\u0001" a model wrote inside a JS string reaches the tool one JSON escape short, as the raw control character
 * (re-bench round 2: the file then held invisible U+0001s that no later SEARCH could match). In the languages where
 * the escape text means the same character, write the escape instead.
 */
export function escapeControlChars(text: string, filePath: string): string {
  if (!UNICODE_ESCAPE_SOURCE.test(filePath) || !RAW_CONTROL.test(text)) return text;
  return text.replace(new RegExp(RAW_CONTROL.source, 'g'), (ch) => SHORT_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Control characters with a one-letter escape keep it. Above all \b: a regex's word boundary written one escape short
 * arrives as a raw backspace (re-bench round 4: /\b(Mr|Dr|...)\./ held U+0008, and the agent spent 700 s on od -c and
 * sed). As \b it is a word boundary in a regex and the same backspace in a string; as \u0008 a regex would demand a
 * literal backspace.
 */
const SHORT_ESCAPES: Record<string, string> = { '\b': '\\b', '\v': '\\v' };

/** The SEARCH with each \u00XX or \xXX escape of a control character turned into the raw character, for a file that holds them raw. */
function rawControlVariant(search: string): string {
  return search.replace(/\\(?:u00([01][0-9a-fA-F])|x([01][0-9a-fA-F])|([bv]))/g, (whole, u: string | undefined, x: string | undefined, letter: string | undefined) => {
    const ch = letter ? (letter === 'b' ? '\b' : '\v') : String.fromCharCode(parseInt((u ?? x)!, 16));
    return RAW_CONTROL.test(ch) ? ch : whole;
  });
}

/**
 * Turn each real newline that falls inside an open '...' or "..." string literal back into the two
 * characters \n. Triple-quoted Python strings and template literals may hold real newlines and are kept;
 * line comments are skipped so an apostrophe in "// don't" does not open a string.
 */
export function reescapeStringNewlines(text: string, filePath = ''): string {
  const hashComments = /\.(py|sh|bash|rb|ya?ml|toml|r|pl)$/i.test(filePath);
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote === '"""' || quote === "'''" || quote === '`') {
      if (ch === '\\') {
        out += ch + (text[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (text.startsWith(quote, i)) {
        out += quote;
        i += quote.length - 1;
        quote = null;
        continue;
      }
      out += ch;
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        out += ch + (text[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === quote) quote = null;
      out += ch;
      continue;
    }
    // A block comment is copied as it is, so an apostrophe inside it does not open a string (CG-5).
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop);
      i = stop - 1;
      continue;
    }
    // A regex literal (after an operator or opening bracket) is copied to its closing slash on the same line.
    if (ch === '/' && text[i + 1] !== '/' && text[i + 1] !== '*' && /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\breturn)\s*$/.test(out.slice(-24))) {
      let k = i + 1;
      let inClass = false;
      while (k < text.length && text[k] !== '\n') {
        if (text[k] === '\\') k += 2;
        else {
          if (text[k] === '[') inClass = true;
          else if (text[k] === ']') inClass = false;
          else if (text[k] === '/' && !inClass) break;
          k += 1;
        }
      }
      if (k < text.length && text[k] === '/') {
        out += text.slice(i, k + 1);
        i = k;
        continue;
      }
    }
    if ((ch === '/' && text[i + 1] === '/') || (hashComments && ch === '#')) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      out += text.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      quote = text.slice(i, i + 3);
      out += quote;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (true) {
    const next = haystack.indexOf(needle, index);
    if (next < 0) break;
    count += 1;
    // Overlapping matches count too: the splice uses the first one, so "a\n\n\nb" with "\n\n" is ambiguous (CG-3).
    index = next + 1;
  }
  return count;
}

function lineForIndex(content: string, index: number): number {
  return content.slice(0, Math.max(0, index)).split('\n').length;
}

export function normalizeAgentPath(path: string): string {
  // A trailing slash named a different key, so the edit missed the file and the empty-SEARCH guard
  // treated it as a create (CG-1).
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/+$/, '');
}

export function applyEditBlocksToContent(path: string, beforeContent: string, edits: EditBlock[], options: EditBlockApplyOptions = {}): EditBlockResult {
  const normalizedPath = normalizeAgentPath(path);
  if (!normalizedPath || normalizedPath.startsWith('../') || normalizedPath.includes('/../')) {
    return { ok: false, diagnostics: [{ path, code: 'INVALID_PATH', message: `Invalid edit path: ${path}` }] };
  }

  let nextContent = beforeContent;
  let exists = options.fileExists ?? true;
  const diagnostics: EditBlockDiagnostic[] = [];
  const nearNotes: string[] = [];

  for (const given of edits) {
    const edit = { ...given, replace: escapeControlChars(given.replace, normalizedPath) };
    if (!edit.search) {
      // Creating a file, or filling one that exists but is empty (e.g. made by touch).
      if (!exists || nextContent.length === 0) {
        nextContent = edit.replace;
        exists = true;
        continue;
      }
      const lineCount = nextContent.split('\n').length;
      diagnostics.push({
        path: normalizedPath,
        code: 'EMPTY_SEARCH',
        // Say exactly what to do next: models otherwise tried rm/touch through run_command.
        message: `${normalizedPath} already exists (${lineCount} lines), so an empty SEARCH cannot create it. Read it, then edit it with SEARCH set to the exact text to change (the whole current content to replace it all).`,
      });
      continue;
    }

    if (!exists) {
      diagnostics.push({
        path: normalizedPath,
        code: 'SEARCH_NOT_FOUND',
        message: 'Target file does not exist. Use an empty SEARCH block to create it safely through edit_file.',
      });
      continue;
    }

    let search = edit.search;
    let replacement = edit.replace;
    const lineEnds = nextContent.match(/\n/g)?.length ?? 0;
    const wholeCrlf = lineEnds > 0 && (nextContent.match(/\r\n/g)?.length ?? 0) === lineEnds;
    if (wholeCrlf && !search.includes('\r\n')) search = search.replace(/\n/g, '\r\n');
    let occurrences = countOccurrences(nextContent, search);
    if (occurrences === 0) {
      const fuzzy = findFuzzySearch(nextContent, edit.search);
      if (fuzzy) {
        // A loose match on a CRLF file ends on the last line's \r; leave it in place.
        search = fuzzy.slice.endsWith('\r') ? fuzzy.slice.slice(0, -1) : fuzzy.slice;
        occurrences = countOccurrences(nextContent, search);
        if (fuzzy.tier === 'indentation') replacement = reindent(replacement.replace(/\r\n/g, '\n'), fuzzy.fromIndent ?? '', fuzzy.toIndent ?? '');
        // A looser match must not bring the model's tabs into a space-indented file (or the reverse).
        if (fuzzy.tier === 'whitespace') replacement = matchIndentStyle(replacement, search, nextContent);
        if (fuzzy.tier === 'unicode') replacement = keepUnchangedTypography(replacement, search);
        // The matched window has no trailing newline; drop one the model added so lines do not merge or double.
        if (/\n$/.test(edit.search) && !search.endsWith('\n')) replacement = replacement.replace(/\r?\n$/, '');
      }
    }
    if (occurrences === 0) {
      // A "\n" escape inside a string literal that reached us as a real newline (one JSON escape too
      // few): restore the escape in SEARCH and REPLACE when that makes SEARCH match. A raw newline cannot
      // sit inside a '...' or "..." literal, so this never changes a correct edit.
      const escapedSearch = reescapeStringNewlines(edit.search, path);
      if (escapedSearch !== edit.search && countOccurrences(nextContent, escapedSearch) > 0) {
        search = escapedSearch;
        occurrences = countOccurrences(nextContent, search);
        replacement = reescapeStringNewlines(edit.replace, path);
      }
    }
    if (occurrences === 0 && RAW_CONTROL.test(nextContent)) {
      // The file holds raw control characters (an earlier write, or another tool), which a model can only type as
      // escapes: let \u0001 in SEARCH stand for the raw U+0001.
      const raw = rawControlVariant(edit.search);
      if (raw !== edit.search && countOccurrences(nextContent, raw) > 0) {
        search = raw;
        occurrences = countOccurrences(nextContent, search);
      }
    }
    // Last, after the exact and loose matches: a SEARCH one or two characters off in a single place still applies, and the
    // result says what differed. Anything less certain stays a failed match.
    if (occurrences === 0) {
      const near = findNearMatch(nextContent, edit.search);
      if (near) {
        search = near.slice;
        occurrences = countOccurrences(nextContent, search);
        if (occurrences === 1) {
          const lastLine = near.startLine + search.split('\n').length - 1;
          nearNotes.push(`SEARCH was not an exact match. It was applied to file lines ${near.startLine}-${lastLine} (${Math.round(near.ratio * 100)}% similar): ${near.differences.join('; ') || 'only line endings or spacing differed'}. Read those lines to check the edit went where you meant.`);
        }
      }
    }
    // Keep the file's own line endings.
    if (regionIsCrlf(nextContent, search)) replacement = replacement.replace(/\r?\n/g, '\r\n');
    if (occurrences === 0) {
      // Already applied: the REPLACE text is in the file and the SEARCH text is not (a retry after
      // an edit that did land, or two edits that overlap). Say so rather than send the model hunting.
      const replaceText = edit.replace.replace(/\r\n/g, '\n').trim();
      const alreadyApplied = replaceText.length > 0 && nextContent.replace(/\r\n/g, '\n').includes(replaceText);
      const similar = findSimilarSpan(nextContent, edit.search);
      const closest = similar ? '' : closestLineSnippet(nextContent, edit.search);
      const hints = [
        alreadyApplied ? 'The REPLACE text is already present in the file, so this edit may already be applied. Read the file before retrying.' : '',
        similar
          ? `Did you mean these lines (file lines ${similar.startLine}-${similar.endLine}, ${Math.round(similar.ratio * 100)}% similar)? Copy the SEARCH text exactly from here:\n${similar.excerpt}`
          : closest
            ? `Closest existing line: ${closest}`
            : 'No similar lines found. Re-read the target range and regenerate the edit.',
      ].filter(Boolean);
      diagnostics.push({
        path: normalizedPath,
        code: 'SEARCH_NOT_FOUND',
        message: `SEARCH block did not match the current file. ${hints.join('\n')}`,
      });
      continue;
    }
    if (occurrences > 1 && edit.replaceAll) {
      // A bare identifier also matches inside longer names ("count" in "counter"). Refuse that rather than
      // rename part of another identifier; the model can name the exact occurrences (CG-2).
      if (/^\w+$/.test(search)) {
        const whole = nextContent.match(new RegExp(`\\b${search}\\b`, 'g'))?.length ?? 0;
        if (whole !== occurrences) {
          diagnostics.push({
            path: normalizedPath,
            code: 'SEARCH_NOT_UNIQUE',
            message: `SEARCH "${search}" also matches inside longer names (${occurrences} matches, ${whole} whole words). Use a SEARCH that includes its surrounding text.`,
          });
          continue;
        }
      }
      nextContent = nextContent.split(search).join(replacement);
      continue;
    }
    if (occurrences > 1) {
      diagnostics.push({
        path: normalizedPath,
        code: 'SEARCH_NOT_UNIQUE',
        message: `SEARCH block matched ${occurrences} times (at lines ${lineNumbersOf(nextContent, search).join(', ')}). Add surrounding lines until it matches exactly once, or set replaceAll: true to change every occurrence.`,
      });
      continue;
    }

    // Literal splice: String.replace would expand $&, $$, $` and $' inside the new code.
    const at = nextContent.indexOf(search);
    nextContent = nextContent.slice(0, at) + replacement + nextContent.slice(at + search.length);
  }

  if (diagnostics.length) return { ok: false, diagnostics };

  return {
    ok: true,
    previews: [
      {
        path: normalizedPath,
        beforeContent,
        afterContent: nextContent,
        beforeExists: options.fileExists ?? true,
        explanation: edits.map((edit) => edit.reason).filter(Boolean).join('\n') || 'Surgical edit block proposal',
        unifiedDiff: unifiedDiff(normalizedPath, beforeContent, nextContent),
        beforeHash: hashContent(beforeContent),
        afterHash: hashContent(nextContent),
        ...(nearNotes.length ? { notes: nearNotes } : {}),
      },
    ],
  };
}

export function applyGroupedEditBlocks(files: Record<string, string>, edits: EditBlock[], options: { existingFiles?: Record<string, boolean> } = {}): EditBlockResult {
  const grouped = new Map<string, EditBlock[]>();
  for (const edit of edits) {
    const normalized = normalizeAgentPath(edit.path);
    grouped.set(normalized, [...(grouped.get(normalized) ?? []), { ...edit, path: normalized }]);
  }

  const previews: EditBlockPreview[] = [];
  const diagnostics: EditBlockDiagnostic[] = [];
  for (const [filePath, fileEdits] of grouped) {
    const before = files[filePath] ?? '';
    const result = applyEditBlocksToContent(filePath, before, fileEdits, { fileExists: options.existingFiles?.[filePath] ?? true });
    if (!result.ok) diagnostics.push(...result.diagnostics);
    else previews.push(...result.previews);
  }

  return diagnostics.length ? { ok: false, diagnostics } : { ok: true, previews };
}

export function parseSearchReplaceBlocks(raw: string): EditBlock[] {
  const edits: EditBlock[] = [];
  const pattern = /<<<<<<< SEARCH(?:\s+path="([^"]+)")?[^\n]*\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  for (const match of raw.matchAll(pattern)) {
    const path = match[1]?.trim();
    if (!path) continue;
    const search = match[2] ?? '';
    const replace = match[3] ?? '';
    edits.push({ path, search, replace, reason: 'Model-generated SEARCH/REPLACE block' });
  }
  return edits;
}

export function validateSyntaxLightweight(path: string, content: string, beforeContent?: string): EditBlockDiagnostic[] {
  const diagnostics: EditBlockDiagnostic[] = [];
  const ext = path.split('.').pop()?.toLowerCase();
  // As for scripts below, a file that was already broken before the edit cannot be blamed on it.
  if (ext === 'json') {
    const jsonc = isJsoncPath(path);
    const after = jsonError(content, jsonc);
    if (after && (beforeContent === undefined || !jsonError(beforeContent, jsonc))) {
      diagnostics.push({ path, code: 'SYNTAX_ERROR', message: after });
    }
  }

  if (ext === 'py') {
    const after = validatePythonIndentation(path, content);
    if (after.length && (beforeContent === undefined || !validatePythonIndentation(path, beforeContent).length)) diagnostics.push(...after);
  }

  if (isScriptPath(path)) {
    const issues = scriptSyntaxIssues(path, content);
    // A file that was already broken before the edit cannot be blamed on it: only report when the
    // edit introduced errors (strictly more than before).
    const before = beforeContent === undefined ? 0 : scriptSyntaxIssues(path, beforeContent).length;
    if (issues.length > before) {
      for (const issue of issues) {
        diagnostics.push({ path, code: 'SYNTAX_ERROR', line: issue.line, column: issue.column, message: `${issue.message} (line ${issue.line}, column ${issue.column}). Fix the edit so the file parses, then retry.` });
      }
    }
  }

  return diagnostics;
}

/** tsconfig, jsconfig and editor settings are JSON with comments and trailing commas. */
function isJsoncPath(filePath: string): boolean {
  const name = filePath.split('/').pop()?.toLowerCase() ?? '';
  return /^(ts|js)config(\..*)?\.json$/.test(name) || filePath.includes('.vscode/') || name.endsWith('.jsonc');
}

/** Remove // and block comments and trailing commas outside strings. */
function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function jsonError(text: string, jsonc: boolean): string {
  try {
    JSON.parse(jsonc ? stripJsonc(text) : text);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Where a line leaves an open triple-quoted string: the delimiter still open after scanning it, or
 * null. Text inside a docstring is not code, so its colons and indentation must not be judged.
 */
function tripleQuoteAfter(line: string, open: '"""' | "'''" | null): '"""' | "'''" | null {
  let state = open;
  let i = 0;
  while (i < line.length) {
    if (state) {
      const end = line.indexOf(state, i);
      if (end < 0) return state;
      i = end + 3;
      state = null;
      continue;
    }
    const ch = line[i]!;
    if (ch === '#') return null;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state = line.slice(i, i + 3) as '"""' | "'''";
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // An ordinary string: skip to its closing quote, stepping over backslash escapes.
      let j = i + 1;
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return state;
}

function validatePythonIndentation(path: string, content: string): EditBlockDiagnostic[] {
  const diagnostics: EditBlockDiagnostic[] = [];
  const indentStack = [0];
  let previousRequiresIndent = false;
  let bracketDepth = 0;
  let backslashContinuation = false;
  const lines = content.split(/\r?\n/);
  let openString: '"""' | "'''" | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    const trimmed = rawLine.trim();
    const lineNumber = index + 1;
    if (openString) {
      // Inside a docstring or multi-line string: only look for where it ends.
      openString = tripleQuoteAfter(rawLine, openString);
      continue;
    }
    if (!trimmed || trimmed.startsWith('#')) continue;

    const leading = rawLine.match(/^[\t ]*/)?.[0] ?? '';
    if (/\t/.test(leading) && / /.test(leading)) {
      diagnostics.push({ path, code: 'SYNTAX_ERROR', line: lineNumber, column: 1, message: 'Python indentation mixes tabs and spaces on the same line.' });
      break;
    }

    const indent = indentationWidth(leading);
    const currentIndent = indentStack[indentStack.length - 1] ?? 0;
    // A physical line is a continuation when the previous logical line left a bracket open or
    // ended with a backslash. Continuation lines have free-form indentation, so skip indent checks.
    const inContinuation = bracketDepth > 0 || backslashContinuation;

    if (!inContinuation && indent > currentIndent) {
      if (!previousRequiresIndent) {
        diagnostics.push({
          path,
          code: 'SYNTAX_ERROR',
          line: lineNumber,
          column: leading.length + 1,
          message: 'Unexpected Python indentation: this line is indented without a preceding block header.',
        });
        break;
      }
      indentStack.push(indent);
    } else if (!inContinuation && indent < currentIndent) {
      while (indentStack.length > 1 && indent < (indentStack[indentStack.length - 1] ?? 0)) indentStack.pop();
      if (indent !== (indentStack[indentStack.length - 1] ?? 0)) {
        diagnostics.push({ path, code: 'SYNTAX_ERROR', line: lineNumber, column: leading.length + 1, message: 'Python indentation does not match any outer indentation level.' });
        break;
      }
    } else if (!inContinuation && previousRequiresIndent && indent === currentIndent) {
      diagnostics.push({ path, code: 'SYNTAX_ERROR', line: lineNumber, column: leading.length + 1, message: 'Expected an indented Python block after a block header.' });
      break;
    }

    const stripped = stripPythonComment(trimmed);
    const newBracketDepth = Math.max(0, bracketDepth + bracketDelta(stripped));
    const endsWithBackslash = stripped.trimEnd().endsWith('\\');
    // Root Cause vs Logic: a block header can complete on the same physical line that closes a
    // multi-line bracket (e.g. `for x in [\n ... \n]:`). The colon only opens an indented block once
    // the statement's brackets are balanced and it is not a backslash continuation. Using the
    // start-of-line continuation flag (the old code) cleared this requirement and falsely rejected
    // the valid indented body that followed.
    openString = tripleQuoteAfter(rawLine, null);
    previousRequiresIndent = !openString && newBracketDepth === 0 && !endsWithBackslash && pythonLineRequiresIndent(trimmed);
    bracketDepth = newBracketDepth;
    backslashContinuation = newBracketDepth === 0 && endsWithBackslash;
  }

  return diagnostics;
}

function indentationWidth(value: string): number {
  let width = 0;
  for (const char of value) width += char === '\t' ? 4 : 1;
  return width;
}

function pythonLineRequiresIndent(trimmedLine: string): boolean {
  return stripPythonComment(trimmedLine).trimEnd().endsWith(':');
}

function stripPythonComment(line: string): string {
  let quote: 'single' | 'double' | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const previous = line[index - 1];
    if (char === "'" && previous !== '\\' && quote !== 'double') quote = quote === 'single' ? null : 'single';
    if (char === '"' && previous !== '\\' && quote !== 'single') quote = quote === 'double' ? null : 'double';
    if (char === '#' && quote == null) return line.slice(0, index);
  }
  return line;
}

function bracketDelta(line: string): number {
  let delta = 0;
  let quote: 'single' | 'double' | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const previous = line[index - 1];
    if (char === "'" && previous !== '\\' && quote !== 'double') quote = quote === 'single' ? null : 'single';
    else if (char === '"' && previous !== '\\' && quote !== 'single') quote = quote === 'double' ? null : 'double';
    else if (quote == null && ['(', '[', '{'].includes(char ?? '')) delta += 1;
    else if (quote == null && [')', ']', '}'].includes(char ?? '')) delta -= 1;
  }
  return delta;
}
