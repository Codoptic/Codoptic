/**
 * A flyer's table of date, time and place rows is set as lines of words, so the same rule that sets a short date line large under
 * the title sets these too (whenWhere.ts). Only rows that rowKind reads as a date, time or place move. A row that is something else
 * stays in the table, and the table goes only when every one of its rows has moved. No value is dropped.
 */
import type { Block } from './model';
import { rowKind } from './whenWhere';

type Table = Extract<Block, { type: 'table' }>;

export function flyerRowsAsLines(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    if (block.type !== 'table' || block.header.length !== 2) {
      out.push(block);
      continue;
    }
    const lines: Block[] = [];
    const kept: (string | number)[][] = [];
    for (const row of block.rows) {
      const [label = '', value = ''] = row.map(String);
      if (rowKind(label, value)) lines.push({ type: 'text', text: value.trim() });
      else kept.push(row);
    }
    if (lines.length === 0) {
      out.push(block);
      continue;
    }
    out.push(...lines);
    if (kept.length) out.push({ ...block, rows: kept } as Table);
  }
  return out;
}
