/** The part of a failed check's output that says what failed: from the first error line, with a little before it, or the end when no line looks like an error. */
const ERROR_LINE = /\berror\b|\bfail|\bfailed\b|✖|✗|\bERR!|\bexpected\b|\bexception\b|\bTypeError\b|\bSyntaxError\b|\bENOENT\b/i;
const CONTEXT_BEFORE = 2;
const SHOWN = 40;
const TAIL = 20;

export function failedPart(output: string): string {
  const lines = output.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  const first = lines.findIndex((line) => ERROR_LINE.test(line));
  if (first === -1) return lines.slice(-TAIL).join('\n');
  return lines.slice(Math.max(0, first - CONTEXT_BEFORE), Math.max(0, first - CONTEXT_BEFORE) + SHOWN).join('\n');
}

/** How many lines the output has, for the card's summary. */
export const outputLines = (output: string): number => output.split('\n').filter((line) => line.trim()).length;
