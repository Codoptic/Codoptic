/**
 * Splits a message into parts that the Markdown parser can read in bounded time. The parser (remark, micromark) slows down
 * superlinearly on a very long block, a table with thousands of rows, and text dense with `*`, `_`, `[` and `` ` `` marks.
 * A server or a phone cannot wait on that, and a synchronous parser cannot be interrupted by a timer.
 *
 * So a message is cut at blank lines outside code fences and each part is parsed on its own. A part that is still too
 * costly is kept as plain text, with every character, rather than dropped. Ordinary answers are parsed in full.
 */

export interface MarkdownPart {
  kind: 'markdown' | 'plain';
  /** The part's text: an exact slice of the message, so a position in it is a position in the message plus `start`. */
  text: string;
  /** Where the part begins in the message. */
  start: number;
}

/** A block longer than this is not parsed as Markdown: it is shown as its own words. Lists and prose stay near linear well past it. */
export const MAX_BLOCK_CHARS = 200_000;
/** A table is parsed in pieces of this many rows, each with the header: the parser's cost on one long table grows superlinearly. */
export const TABLE_ROWS_PER_PART = 200;
/** Text this dense in marks is shown as its own words, past the length below. */
const DENSE_MARKS = 0.25;
const DENSE_MIN_CHARS = 2_000;
const MARKS = /[*_`[\]]/g;
const FENCE = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}/m;
/** A link reference definition, such as `[1]: https://example.com`. */
const DEFINITION = /^ {0,3}\[[^\]]+\]:\s*\S/;

function tooCostly(text: string): boolean {
  if (text.length > MAX_BLOCK_CHARS) return true;
  if (text.length > DENSE_MIN_CHARS && (text.match(MARKS)?.length ?? 0) > text.length * DENSE_MARKS) return true;
  return false;
}

/**
 * The message as blocks, cut at blank lines outside code fences. A block of only link definitions joins the block before
 * it, so the references it serves are in the same parse. An indented line after a blank line joins the item or quote before it.
 */
export function markdownParts(source: string): MarkdownPart[] {
  const text = source.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const offsets: number[] = [];
  let at = 0;
  for (const line of lines) {
    offsets.push(at);
    at += line.length + 1;
  }
  // Each block is a range of lines, [first, last], with blank lines allowed only inside it.
  const ranges: Array<{ first: number; last: number }> = [];
  let fence: string | null = null;
  let open: { first: number; last: number } | null = null;
  let afterBlank = false;
  lines.forEach((line, index) => {
    const opened = FENCE.exec(line);
    if (fence === null && opened) fence = opened[1]![0]!.repeat(3);
    else if (fence !== null && FENCE_CLOSE.test(line) && line.trim().startsWith(fence)) fence = null;
    const blank = fence === null && line.trim() === '';
    if (blank) {
      if (open) ranges.push(open);
      open = null;
      afterBlank = true;
      return;
    }
    const continues = afterBlank && fence === null && /^\s{2,}\S/.test(line) && ranges.length > 0;
    afterBlank = false;
    if (continues) {
      // Continues the item or quote before it, so it is the same block.
      open = { first: ranges.pop()!.first, last: index };
      return;
    }
    if (!open) open = { first: index, last: index };
    else open.last = index;
  });
  if (open) ranges.push(open);

  // A block of only link definitions joins the block before it, or the block after it when it opens the message.
  const merged: Array<{ first: number; last: number }> = [];
  let leading: { first: number; last: number } | undefined;
  for (const range of ranges) {
    const body = lines.slice(range.first, range.last + 1).filter((line) => line.trim() !== '');
    const onlyDefinitions = body.length > 0 && body.every((line) => DEFINITION.test(line));
    const previous = merged.at(-1);
    if (onlyDefinitions) {
      if (previous) previous.last = range.last;
      else if (leading) leading.last = range.last;
      else leading = { ...range };
    } else if (leading) {
      merged.push({ first: leading.first, last: range.last });
      leading = undefined;
    } else {
      merged.push({ ...range });
    }
  }
  if (leading) merged.push(leading);

  const parts: MarkdownPart[] = [];
  for (const { first, last } of merged) {
    const part = lines.slice(first, last + 1).join('\n');
    if (isTable(lines, first, last) && last - first + 1 > TABLE_ROWS_PER_PART) {
      // Each piece is the header and rule with its own rows. The pieces are not slices of the message, but a table has no
      // diagram or link definition whose place matters, so only the words are needed.
      const header = lines.slice(first, first + 2);
      for (let row = first + 2; row <= last; row += TABLE_ROWS_PER_PART) {
        const rows = lines.slice(row, Math.min(last, row + TABLE_ROWS_PER_PART - 1) + 1);
        parts.push({ kind: 'markdown', text: [...header, ...rows].join('\n'), start: offsets[row]! });
      }
      continue;
    }
    parts.push({ kind: tooCostly(part) ? 'plain' : 'markdown', text: part, start: offsets[first]! });
  }
  return parts;
}

/** A block that opens with a header row and a rule: a Markdown table. */
function isTable(lines: string[], first: number, last: number): boolean {
  return last - first >= 2 && lines[first]!.includes('|') && TABLE_RULE.test(lines[first + 1] ?? '');
}
