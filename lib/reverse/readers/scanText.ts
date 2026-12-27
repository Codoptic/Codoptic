import { redactSecretText } from '@/lib/security/secrets';
import { addFact, clip, type Scan } from '../scan';

export interface Rule {
  /** A fixed kind, or a function of the captured value (e.g. route versus endpoint). */
  kind: string | ((value: string) => string);
  re: RegExp;
  /** The value to record; the whole match when omitted. Return undefined to skip a match. */
  pick?: (m: RegExpExecArray) => string | undefined;
  /** Most matches recorded for this rule in one file. */
  max?: number;
  /** Banners and module marks live in comments; other rules skip matches on comment lines. */
  inComments?: boolean;
}

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|<!--)/;

/** A window of text around a match, so a quote can hold the whole value even in a one-line minified file. */
export function windowAround(text: string, index: number, length: number, pad = 60, max = 300): string {
  const start = Math.max(0, index - pad);
  const end = Math.min(text.length, index + length + pad);
  return clip(text.slice(start, end), max);
}

/** Line numbers and line starts for any character index, by binary search over the newline positions. */
export function lineIndex(text: string): { lineOf: (index: number) => number; startOf: (index: number) => number } {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const find = (index: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  return { lineOf: (index) => find(index) + 1, startOf: (index) => starts[find(index)] ?? 0 };
}

/** Runs each rule over the text and records a fact per match, with file and line as its location. */
export function scanRules(scan: Scan, file: string, text: string, rules: Rule[], how: string): void {
  const lines = lineIndex(text);
  for (const rule of rules) {
    const re = new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`);
    let count = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      if (!rule.inComments && COMMENT_LINE.test(text.slice(lines.startOf(m.index), lines.startOf(m.index) + 200))) continue;
      const value = rule.pick ? rule.pick(m) : m[0];
      if (value !== undefined && value.trim() !== '') {
        const kind = typeof rule.kind === 'function' ? rule.kind(value) : rule.kind;
        // A window that catches a credential next to the match would turn a valid fact into a secret one; quote only the match then.
        const wide = windowAround(text, m.index, m[0].length);
        addFact(scan, {
          kind,
          where: `${file}:${lines.lineOf(m.index)}`,
          text: wideIsSafe(wide) ? wide : m[0],
          key: value,
          value,
          how,
        });
        count += 1;
        if (rule.max !== undefined && count >= rule.max) {
          // Stopping at the rule's own limit is a cap too: the file may hold more.
          if (!scan.cappedKinds.includes(kind)) scan.cappedKinds.push(kind);
          break;
        }
      }
    }
  }
}

function wideIsSafe(text: string): boolean {
  return redactSecretText(text) === text;
}
