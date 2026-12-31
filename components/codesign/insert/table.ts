/**
 * A table on a board: built from words, read back from the tree, and changed a row, column or cell at a time. Changes are
 * small operations on the table's own rows and cells, so a table someone styled keeps its styling. Pure.
 */
import type { DesignElement, DesignNode, DesignOp } from '@/lib/codesign/types';
import { textOf } from '../editor/elements';

/** The longest words a cell takes: a cell is for a value or a short label. */
export const MAX_CELL = 200;

const TABLE_STYLE = { 'border-collapse': 'collapse', 'font-family': 'var(--font-sans)', color: 'var(--colour-ink)' };
// Sized by the type, with room for a line in a blank cell: blank rows were slivers on a slide (31 Dec 2026).
const CELL_STYLE = { padding: '0.5em 0.75em', height: '2.3em', 'box-sizing': 'border-box', border: '1px solid var(--colour-line, var(--colour-muted))', 'text-align': 'left' };
const HEAD_STYLE = { ...CELL_STYLE, 'font-weight': '600', 'background-color': 'var(--colour-surface)' };

function cell(id: string, tag: 'th' | 'td', value: string): DesignElement {
  return { id, tag, style: tag === 'th' ? { ...HEAD_STYLE } : { ...CELL_STYLE }, children: value ? [{ text: value }] : [] };
}

/** A table of the words given: the first row is the heading. Each row is one row of cells. */
export function tableElement(id: string, grid: string[][], at: { x: number; y: number }, font = 16): DesignElement {
  const rows = grid.map((words, r) => ({
    id: `${id}-r${r}`,
    tag: 'tr' as const,
    style: {},
    children: words.map((w, c): DesignNode => cell(`${id}-r${r}c${c}`, r === 0 ? 'th' : 'td', w)),
  }));
  return {
    id,
    tag: 'table',
    style: { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px`, ...TABLE_STYLE, 'font-size': `${font}px` },
    children: [
      { id: `${id}-head`, tag: 'thead', style: {}, children: rows.slice(0, 1) },
      { id: `${id}-body`, tag: 'tbody', style: {}, children: rows.slice(1) },
    ],
  };
}

/** The table's rows, heading first, each row's own elements. */
function rowsOf(table: DesignElement): DesignElement[] {
  return table.children.flatMap((section) => ('tag' in section && (section.tag === 'thead' || section.tag === 'tbody') ? section.children.filter((r): r is DesignElement => 'tag' in r && r.tag === 'tr') : []));
}

/** The words in each cell, row by row, or null when the element is not a table. */
export function tableGridOf(table: DesignElement): string[][] | null {
  if (table.tag !== 'table') return null;
  const rows = rowsOf(table);
  if (rows.length === 0) return null;
  return rows.map((row) => row.children.filter((c): c is DesignElement => 'tag' in c).map((c) => textOf(c)));
}

/** The number of columns: the longest row. */
function columnsOf(table: DesignElement): number {
  return Math.max(0, ...rowsOf(table).map((row) => row.children.filter((c) => 'tag' in c).length));
}

/** A new row at the end of the body, with a blank cell for each column. */
export function addRowOps(board: string, table: DesignElement, newId: () => string): DesignOp[] {
  const body = table.children.find((s): s is DesignElement => 'tag' in s && s.tag === 'tbody') ?? table;
  const columns = Math.max(1, columnsOf(table));
  const row: DesignElement = { id: newId(), tag: 'tr', style: {}, children: Array.from({ length: columns }, () => cell(newId(), 'td', '')) };
  return [{ op: 'insert', board, at: { parent: body.id }, element: row }];
}

/** Removes one row by its id. The table keeps at least one row. */
export function removeRowOps(board: string, table: DesignElement, rowId: string): DesignOp[] {
  const rows = rowsOf(table);
  if (rows.length <= 1 || !rows.some((r) => r.id === rowId)) return [];
  return [{ op: 'remove', board, id: rowId }];
}

/** A new column at the right: a heading cell in the heading row, a blank cell in every other row. */
export function addColumnOps(board: string, table: DesignElement, newId: () => string): DesignOp[] {
  return rowsOf(table).map((row, r) => ({ op: 'insert' as const, board, at: { parent: row.id }, element: cell(newId(), r === 0 ? 'th' : 'td', '') }));
}

/** Removes the last column from every row. The table keeps at least one column. */
export function removeColumnOps(board: string, table: DesignElement): DesignOp[] {
  if (columnsOf(table) <= 1) return [];
  return rowsOf(table).flatMap((row) => {
    const last = row.children.filter((c): c is DesignElement => 'tag' in c).pop();
    return last ? [{ op: 'remove' as const, board, id: last.id }] : [];
  });
}

/** The words of one cell changed, or null when they are too long to take. */
export function cellOps(board: string, cellId: string, text: string): DesignOp[] | null {
  if (text.length > MAX_CELL) return null;
  return [{ op: 'text', board, id: cellId, text }];
}

/** Each row's id and its cells' ids and words, in order, for the grid to show and change. */
export function tableRows(table: DesignElement): Array<{ id: string; cells: Array<{ id: string; text: string }> }> {
  return rowsOf(table).map((row) => ({
    id: row.id,
    cells: row.children.flatMap((c) => ('tag' in c ? [{ id: c.id, text: textOf(c) }] : [])),
  }));
}
