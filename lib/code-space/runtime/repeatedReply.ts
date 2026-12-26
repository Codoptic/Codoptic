/** Lines in a row that must only repeat what came just before them. */
const REPEATED_LINES = 24;
/** Longest group of lines looked for as the thing being repeated. */
const LONGEST_GROUP = 4;

/**
 * A model can fall into writing the same line or two until its output limit ("Let me run lint:", 91,841 characters and 187 s
 * in re-bench proof-dls-2, then four more such replies). When the end of `text` is only that, returns the text up to the end
 * of the first copy; otherwise undefined. It compares lines with each other and knows no phrases.
 */
export function withoutRepeats(text: string): string | undefined {
  const lines = [...text.matchAll(/[^\n]*\S[^\n]*/g)].map((match) => ({ text: match[0].trim(), end: match.index + match[0].length }));
  // The last line may still be arriving.
  if (!text.endsWith('\n')) lines.pop();
  for (let group = 1; group <= LONGEST_GROUP; group += 1) {
    let from = lines.length;
    while (from > group && lines[from - 1]!.text === lines[from - 1 - group]!.text) from -= 1;
    if (lines.length - from >= REPEATED_LINES) return text.slice(0, lines[from - 1]!.end);
  }
  return undefined;
}
