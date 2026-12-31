/**
 * A flyer's table of date, time and place rows is set as lines of words, so the same rule that sets a short date line large under
 * the title sets these too (whenWhere.ts). Rows are read from the header row too, since a model often sends the first fact there.
 * Only rows that rowKind reads as a date, time or place move. A row that is something else stays in the table, and the table goes
 * only when every one of its rows has moved. No value is dropped; a start or end label keeps its meaning.
 */
import type { Block } from './model';
import { holdsWhenWords, rowKind } from './whenWhere';

type Table = Extract<Block, { type: 'table' }>;
type Cells = (string | number)[];

const START = /^starts?$/i;
const END = /^ends?$/i;
const label = (row: Cells) => String(row[0] ?? '').trim();
const value = (row: Cells) => String(row[1] ?? '').trim();
const textBlock = (text: string): Block => ({ type: 'text', text });

/** The lines a set of moved rows becomes. A start and an end row together read "9 AM to 3 PM"; an end alone reads "Ends 3 PM". */
function linesFor(rows: Cells[]): Block[] {
  const starts = rows.filter((r) => START.test(label(r)));
  const ends = rows.filter((r) => END.test(label(r)));
  const paired = starts.length === 1 && ends.length === 1;
  const lines: Block[] = [];
  for (const row of rows) {
    if (paired && START.test(label(row))) lines.push(textBlock(`${value(row)} to ${value(ends[0]!)}`));
    else if (paired && END.test(label(row))) continue;
    else if (START.test(label(row))) lines.push(textBlock(`Starts ${value(row)}`));
    else if (END.test(label(row))) lines.push(textBlock(`Ends ${value(row)}`));
    else lines.push(textBlock(value(row)));
  }
  return lines;
}

export function flyerRowsAsLines(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    if (block.type !== 'table' || block.header.length !== 2) {
      out.push(block);
      continue;
    }
    const all: Cells[] = [block.header, ...block.rows];
    const moved: Cells[] = [];
    const kept: Cells[] = [];
    for (const row of all) (rowKind(label(row), value(row)) ? moved : kept).push(row);
    if (moved.length === 0) {
      out.push(block);
      continue;
    }
    const headerMoved = rowKind(label(block.header), value(block.header)) !== undefined;
    out.push(...linesFor(moved));
    // A header that only names the columns is not a row: with every data row moved, the table goes.
    if (kept.length === 0 || (!headerMoved && kept.length === 1)) continue;
    let header = block.header;
    let body = kept.slice(1);
    if (headerMoved) {
      // The table left needs a header of its own: its first row, when that holds no fact and at least one row follows it.
      const first = kept[0]!;
      if (kept.length >= 2 && !holdsWhenWords(first.map(String).join(' '))) {
        header = first.map(String);
        body = kept.slice(1);
      } else {
        header = ['Detail', 'Information'];
        body = kept;
      }
    }
    out.push({ ...block, header, rows: body } as Table);
  }
  return out;
}
