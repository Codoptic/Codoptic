import { failedNamesLine, failedTestList } from './checkCommands';

/**
 * What is kept of a check's output. Until 2 January 2027 that was its first 1,200 characters. A test runner prints what passed first and
 * what failed last, so a long goal was told for two hours that "npm test fails", followed by twenty lines of passing tests, while one of
 * its 1,103 tests failed. The whole text stays in the artifact.
 */
const FAILED_CHARS = 4_000;
const PASSED_CHARS = 1_200;
/** The end of the output, where the counts are, next to the part that says what failed. */
const END_CHARS = 700;

/** Where a runner starts to say what failed, each in its own shape. The first one found in this order counts. */
const SECTIONS = [
  /^\s*✖ failing tests:/m, // node --test
  /^[^\n]*Failed (?:Tests|Suites) \d+/m, // vitest
  /^=+ (?:FAILURES|ERRORS) =+/m, // pytest
  /^failures:\s*$/m, // cargo
  /^\s*\d+ failing\b/m, // mocha
  /^\s*● /m, // jest
  /^\s*--- FAIL/m, // go
  /^\s*not ok \d+/m, // TAP
];
/** A line that reports something that passed, whatever its name says: "✔ throws an error". */
const PASSED_LINE = /^\s*(?:[✔✓√]|ok \d+\b|PASS\b)/;
const FAILURE_WORDS = /\b(?:error|errors|failed|failure|failing|exception|traceback|panic(?:ked)?|FAIL)\b|[✖✗✕×✘]/i;

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

function failureStart(text: string): number {
  for (const section of SECTIONS) {
    const at = section.exec(text)?.index;
    if (at !== undefined) return at;
  }
  let at = 0;
  for (const line of text.split('\n')) {
    if (!PASSED_LINE.test(line) && FAILURE_WORDS.test(line)) return at;
    at += line.length + 1;
  }
  return -1;
}

const upToLine = (text: string, max: number) => {
  if (text.length <= max) return text;
  const end = text.lastIndexOf('\n', max);
  return text.slice(0, end > max * 0.5 ? end : max);
};
const fromLine = (text: string, max: number) => {
  if (text.length <= max) return text;
  const start = text.indexOf('\n', text.length - max);
  return text.slice(start >= 0 && start < text.length - max * 0.5 ? start + 1 : text.length - max);
};

/** The part of a check's output that says what came of it: what failed and the counts at the end. Short output is kept as it is. */
export function shownOfCheck(output: string, failed: boolean, artifactId?: string, max = failed ? FAILED_CHARS : PASSED_CHARS): string {
  if (output.length <= max) return output;
  const text = plain(output);
  if (text.length <= max) return text;
  const left = (count: number) => `[${count} characters left out${artifactId ? `; read the full output via read_artifact id=${artifactId}` : ''}]`;
  const start = failed ? failureStart(text) : -1;
  const end = fromLine(text, start < 0 ? max : Math.min(END_CHARS, Math.floor(max / 3)));
  if (start < 0) return `${left(text.length - end.length)}\n${end}`;
  const names = failedTestList(text);
  const named = names.total ? `Failed: ${failedNamesLine({ ...names, artifactId })}\n` : '';
  const body = text.slice(start);
  const room = max - Math.min(named.length, max / 2);
  const before = start > 0 ? `${left(start)}\n` : '';
  if (body.length <= room) return `${named}${before}${body}`;
  const head = upToLine(body, room - end.length);
  return `${named}${before}${head}\n${left(body.length - head.length - end.length)}\n${end}`;
}

/** Of a check that fails in very many places. */
export const MOST_FAILURE_KEYS = 3_000;

/**
 * Lines that report a failure, with numbers, times and hashes normalised, counted: a second copy of an old error is a new failure.
 * A test that passed is none, though its name may say "error".
 */
export function failureLines(output: string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!line || PASSED_LINE.test(line) || !/\b(?:error|errors|fail|failed|failure|failing|exception|not ok|assert(?:ion)?)\b|[✖✕✗×✘]/i.test(line)) continue;
    const key = line
      .toLowerCase()
      .replace(/\b[0-9a-f]{7,}\b/g, '#')
      .replace(/\d+(?:\.\d+)?\s*(?:ms|s|m)\b/g, '#t')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ');
    lines.set(key, (lines.get(key) ?? 0) + 1);
  }
  return lines;
}
