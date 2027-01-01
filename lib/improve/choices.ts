/**
 * The numbers in a measure's output, each with the rule that reads it (V2 piece 3). A person picks a number on the card instead of
 * writing a pattern: the pattern is built from the text around that number, with the other numbers on the lines left as wildcards,
 * so the same rule reads the same number from a second output with other values. Only a rule that reads exactly one number in the
 * output it came from is offered. Pure text: it is shared by the route and the card.
 */
import { readNumber, type NumberRule } from './measure';

export interface NumberChoice {
  value: number;
  /** The line, or the JSON path and value, as the person reads it beside the number. */
  context: string;
  rule: NumberRule;
}

/** One number as written, with thousands marks or decimals, as a regular expression. */
const NUMBER_SOURCE = '\\d+(?:,\\d{3})*(?:\\.\\d+)?';
const NUMBER_TOKEN = /\d+(?:,\d{3})*(?:\.\d+)?/g;
/** Characters of the same line kept on each side of the number: enough to tell it apart, few enough to survive other values. */
const CONTEXT_CHARS = 30;
const MAX_CHOICES = 12;
const MAX_JSON_DEPTH = 6;

const escapeLiteral = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Literal text as a pattern: each number in it becomes a wildcard, so another value still matches. */
function wildcardText(text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    out += escapeLiteral(text.slice(last, match.index));
    out += NUMBER_SOURCE;
    last = match.index + match[0].length;
  }
  return out + escapeLiteral(text.slice(last));
}

function jsonChoices(node: unknown, path: string[], found: NumberChoice[]): void {
  if (found.length >= MAX_CHOICES || path.length > MAX_JSON_DEPTH) return;
  if (typeof node === 'number' && Number.isFinite(node) && path.length > 0) {
    found.push({ value: node, context: `${path.join('.')}: ${node}`, rule: { kind: 'json', path } });
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) jsonChoices(child, [...path, key], found);
  }
}

/** The numbers a run printed, each with the rule that reads it and only its own value. At most twelve, in output order. */
export function numberChoices(output: string): NumberChoice[] {
  const text = output.trim();
  const found: NumberChoice[] = [];
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      jsonChoices(JSON.parse(text), [], found);
      return found.filter((choice) => readNumber(output, choice.rule).ok);
    } catch {
      // Not JSON after all: read it as lines.
    }
  }
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    if (found.length >= MAX_CHOICES) break;
    for (const match of line.matchAll(NUMBER_TOKEN)) {
      if (found.length >= MAX_CHOICES) break;
      const start = match.index;
      const end = start + match[0].length;
      const before = line.slice(Math.max(0, start - CONTEXT_CHARS), start);
      const after = line.slice(end, end + CONTEXT_CHARS);
      const pattern = `${wildcardText(before)}(${NUMBER_SOURCE})${wildcardText(after)}`;
      if (seen.has(pattern)) continue;
      seen.add(pattern);
      const rule: NumberRule = { kind: 'line', pattern };
      const read = readNumber(output, rule);
      if (!read.ok) continue;
      found.push({ value: read.value, context: line.trim().slice(0, 120), rule });
    }
  }
  return found;
}
