/**
 * Models write what a box says without quotes: `D[Set min = items[0].price]`, `A[largest(items)]`. Mermaid reads those brackets as
 * its own and draws nothing. Both flowcharts asked for in one test on 30 December 2026 failed so. This puts such labels in quotes, which
 * is what the writer meant. It is used only after Mermaid has refused the source, and changes nothing but the quotes.
 */

/** What opens and closes a box, longest first, so `((` is not read as `(`. */
const SHAPES = [['(((', ')))'], ['((', '))'], ['([', '])'], ['[(', ')]'], ['[[', ']]'], ['{{', '}}'], ['[', ']'], ['(', ')'], ['{', '}']] as const;
/** Characters Mermaid takes for its own inside a label without quotes. */
const TROUBLE = /[()[\]{}<>"|]/;
/** What may follow a box: the end, another box, a class, or a line to the next. */
const AFTER = /^\s*(?:$|;|&|:::|%%|~~~|[<ox]?(?:--|==|-\.))/;
const LINE_MAX = 2_000;

const quoted = (label: string): string => `"${label.trim().replace(/"/g, '#quot;')}"`;
const isQuoted = (label: string): boolean => /^\s*"[^"]*"\s*$/.test(label);

/** The source with troublesome labels in quotes, or null when it is no flowchart or there is nothing to change. */
export function quoteMermaidLabels(source: string): string | null {
  if (!/^\s*(?:---[\s\S]*?\n---\s*\n)?(?:\s*%%[^\n]*\n)*\s*(?:flowchart|graph)\b/.test(source)) return null;
  const fixed = source.split('\n').map((line) => (line.length > LINE_MAX || /^\s*(?:%%|classDef|class|style|linkStyle|click|flowchart|graph|direction|end\b)/.test(line) ? line : quoteLine(line))).join('\n');
  return fixed === source ? null : fixed;
}

function quoteLine(line: string): string {
  let out = '';
  let at = 0;
  while (at < line.length) {
    // The words on a line between boxes: -->|text (x)|
    const said = /^\|([^|]*)\|/.exec(line.slice(at));
    if (said) {
      out += TROUBLE.test(said[1]!) && !isQuoted(said[1]!) ? `|${quoted(said[1]!)}|` : said[0];
      at += said[0].length;
      continue;
    }
    // A box opens right after its name.
    const shape = /[\w-]/.test(line[at - 1] ?? '') ? SHAPES.find(([open]) => line.startsWith(open, at)) : undefined;
    const box = shape && boxAt(line, at, shape);
    if (!box) {
      out += line[at];
      at += 1;
      continue;
    }
    out += TROUBLE.test(box.label) && !isQuoted(box.label) ? `${shape[0]}${quoted(box.label)}${shape[1]}` : line.slice(at, box.end);
    at = box.end;
  }
  return out;
}

/** The box ends at the first closing mark that something allowed after a box follows, not at the first bracket inside its words. */
function boxAt(line: string, at: number, [open, close]: readonly [string, string]): { label: string; end: number } | undefined {
  const from = at + open.length;
  for (let to = line.indexOf(close, from); to !== -1; to = line.indexOf(close, to + 1)) {
    const end = to + close.length;
    if (to > from && AFTER.test(line.slice(end))) return { label: line.slice(from, to), end };
  }
  return undefined;
}
