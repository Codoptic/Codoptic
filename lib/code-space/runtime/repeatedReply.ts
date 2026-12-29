/** Lines in a row that must only repeat what came just before them. */
const REPEATED_LINES = 24;
/** Longest group of lines looked for as the thing being repeated. */
const LONGEST_GROUP = 4;
/** Longest block of lines looked for as one written several times. */
const LONGEST_BLOCK = 1_500;
/** Shortest and longest piece of one line looked for as the thing being repeated. */
const RUN_ON_UNIT = [40, 400] as const;
const RUN_ON_PADDING = 8_000;

/** This many short lines in a row, all built from this few different words, say nothing new. */
const ROTATED_LINES = 16;
const FEW_WORDS = 20;
/** And at least this many words in them, so a list of one-word lines is not taken for it. */
const ENOUGH_WORDS = 32;
const SHORT_LINE_WORDS = 16;
/** Each different word is used this many times on average. A numbered list brings a new one on every line. */
const TIMES_USED = 2.5;

/** Lines of a reply, without a last line that is still arriving. */
function replyLines(text: string): Array<{ text: string; end: number }> {
  const lines = [...text.matchAll(/(?:(?![.!?:]\p{Lu})[^\n])*[^\n]?/gu)].filter((match) => match[0].trim()).map((match) => ({ text: match[0].trim(), end: match.index + match[0].length }));
  if (!text.endsWith('\n')) lines.pop();
  return lines;
}

/**
 * The same line, or the same few lines, copied at least 24 times. Used while a file is being written, because the
 * looser word check treats a barrel of `export` lines as stuck. Returns the text through the first copy.
 */
export function withoutExactRepeats(text: string): string | undefined {
  const lines = replyLines(text);
  for (let group = 1; group <= LONGEST_GROUP; group += 1) {
    let from = lines.length;
    while (from > group && lines[from - 1]!.text === lines[from - 1 - group]!.text) from -= 1;
    if (lines.length - from >= REPEATED_LINES) return text.slice(0, lines[from - 1]!.end);
  }
  // A longer block, up to a whole file, written over and over: 116,007 characters came back for a file of 134 lines (goal-long3).
  // Three copies in a row at least, so two alike functions or test cases are never taken for it.
  for (let group = LONGEST_GROUP + 1; group * 3 <= lines.length && group <= LONGEST_BLOCK; group += 1) {
    let from = lines.length;
    while (from > group && lines[from - 1]!.text === lines[from - 1 - group]!.text) from -= 1;
    if (lines.length - from < Math.max(REPEATED_LINES, group * 2)) continue;
    return text.slice(0, lines[from - 1]!.end);
  }
  return withoutRunOn(text);
}

/** The same words over and over in one line, with no line end between the copies. */
function withoutRunOn(text: string): string | undefined {
  for (let unit = RUN_ON_UNIT[0]; unit <= RUN_ON_UNIT[1] && unit * REPEATED_LINES <= text.length; unit += 1) {
    const last = text.slice(-unit);
    if (text.slice(-2 * unit, -unit) !== last || last.includes('\n')) continue;
    let from = text.length - unit;
    while (from >= unit && text.slice(from - unit, from) === last) from -= unit;
    // Padding and rows of zeros are real data, so a unit of a few characters has to go on for much longer.
    if (text.length - from >= (new Set(last).size < 8 ? RUN_ON_PADDING : unit * REPEATED_LINES)) return text.slice(0, from + unit);
  }
  return undefined;
}

/**
 * A model can fall into writing the same line or two until its output limit ("Let me run lint:", 91,841 characters and 187 s
 * in re-bench proof-dls-2, then four more such replies). When the end of `text` is only that, returns the text up to the end
 * of the first copy; otherwise undefined. It compares lines with each other and knows no phrases.
 */
export function withoutRepeats(text: string): string | undefined {
  const exact = withoutExactRepeats(text);
  if (exact !== undefined) return exact;
  // Said over and over it can also run on in one line, with nothing between the copies: "Let me read the log.Let me read the log."
  const lines = replyLines(text);
  // The same thing in changing words: "Let me call edit_file:", "OK enough, calling edit_file now:", and no call. In 351 long replies of
  // one day 62 ended so, a third of all they wrote. The wordings differ, the words do not. Numbers count, or a table would match.
  const wordsOf = (line: string) => line.toLowerCase().match(/[\p{L}\p{N}_'.]+/gu) ?? [];
  let from = lines.length - ROTATED_LINES;
  if (from < 0) return undefined;
  const tail = lines.slice(from).map((line) => wordsOf(line.text));
  const all = tail.flat();
  const used = new Set(all);
  if (all.length < ENOUGH_WORDS || used.size > FEW_WORDS || all.length < used.size * TIMES_USED || tail.some((words) => !words.length || words.length > SHORT_LINE_WORDS)) return undefined;
  while (from > 0) {
    const words = wordsOf(lines[from - 1]!.text);
    if (!words.length || words.length > SHORT_LINE_WORDS || words.some((word) => !used.has(word))) break;
    from -= 1;
  }
  return text.slice(0, lines[from]!.end);
}
