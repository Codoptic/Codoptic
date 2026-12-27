import type { UsageDay } from '@/lib/analytics/types';
import { gridLayout } from '../grid';

/**
 * Board layout for the snake: which cells exist, how big they are on this stage, and the path the snake takes over them.
 * Everything here is pure, so the fit and the route can be tested without a canvas.
 *
 * Two shapes. A long range (more than 120 days) is a calendar: a column per week and a row per weekday, as on GitHub, folded into
 * one or more bands so it fills the width without shrinking. A short range (7, 30, 90 days) is rows of days across the width.
 */

/** Longer ranges use the calendar; shorter ones use rows of days. */
export const CALENDAR_FROM_DAYS = 120;

export interface Board {
  kind: 'calendar' | 'rows';
  cols: number;
  rows: number;
  /** Weekday rows per calendar band (7); for the rows layout, the whole board. */
  bandRows: number;
  /** Index into `report.days` per cell (row-major), or -1 where no day falls. */
  dayAt: Int32Array;
  /** Position on the snake's path for each cell (row-major). A permutation of 0 to cols*rows-1. */
  stepOf: Int32Array;
}

export interface BoardLabel {
  text: string;
  /** Top-left corner of the text, in stage pixels. */
  x: number;
  y: number;
  kind: 'month' | 'weekday';
}

export interface BoardLayout {
  board: Board;
  /** Distance between cell centres. */
  pitchX: number;
  pitchY: number;
  /** Centre of cell (0, 0). */
  x0: number;
  y0: number;
  /** Extra space before each calendar band (for its month labels). */
  bandGap: number;
  /** Drawn size of a cell as a fraction of its pitch. */
  fill: number;
  labels: BoardLabel[];
  /** Space under the board for the score line. */
  footer: number;
  /** Stage size this layout was made for: the drawn board sits inside it. */
  width: number;
  height: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Cell at a point on the snake's path (row-major index). Consecutive steps are always neighbours. */
export function pathCell(board: Board, step: number): number {
  if (board.kind === 'calendar') {
    // Down one column, up the next: every step moves to the next row or the next column.
    const col = Math.floor(step / board.rows);
    const k = step % board.rows;
    const row = col % 2 === 0 ? k : board.rows - 1 - k;
    return row * board.cols + col;
  }
  // Across one row, back along the next.
  const row = Math.floor(step / board.cols);
  const k = step % board.cols;
  const col = row % 2 === 0 ? k : board.cols - 1 - k;
  return row * board.cols + col;
}

function makeBoard(kind: Board['kind'], cols: number, rows: number, bandRows: number, days: UsageDay[], cellOf: (i: number) => { col: number; row: number } | null): Board {
  const total = cols * rows;
  const dayAt = new Int32Array(total).fill(-1);
  for (let i = 0; i < days.length; i++) {
    const c = cellOf(i);
    if (c) dayAt[c.row * cols + c.col] = i;
  }
  const board: Board = { kind, cols, rows, bandRows, dayAt, stepOf: new Int32Array(total) };
  for (let s = 0; s < total; s++) board.stepOf[pathCell(board, s)] = s;
  return board;
}

/** Calendar board with `bands` bands stacked top to bottom. */
function calendarBoard(days: UsageDay[], bands: number, weekOf: Map<number, number>, weeks: number): Board {
  const cols = Math.ceil(weeks / bands);
  const rows = 7 * bands;
  return makeBoard('calendar', cols, rows, 7, days, (i) => {
    const week = weekOf.get(i);
    if (week === undefined) return null;
    const band = Math.floor(week / cols);
    const weekday = new Date(`${days[i]!.day}T00:00:00Z`).getUTCDay();
    return { col: week % cols, row: band * 7 + weekday };
  });
}

/** Rows of days: `cols` days across, the rest below. */
function rowsBoard(days: UsageDay[], cols: number): Board {
  const rows = Math.max(1, Math.ceil(days.length / cols));
  return makeBoard('rows', cols, rows, rows, days, (i) => ({ col: i % cols, row: Math.floor(i / cols) }));
}

/**
 * Lay the board out on a stage of width `w`. The board takes the whole width (a calendar folds into bands, rows of days take as many
 * columns as keep the cells readable), is centred, and the stage height is the height the board needs, so no space is left empty.
 */
export function layoutBoard(days: UsageDay[], w: number, phone: boolean): BoardLayout {
  return days.length > CALENDAR_FROM_DAYS ? calendarLayout(days, w, phone) : rowsLayout(days, w, phone);
}

function calendarLayout(days: UsageDay[], w: number, phone: boolean): BoardLayout {
  const pad = phone ? 8 : 12;
  const labelW = phone ? 26 : 34;
  const labelTop = 18;
  const bandGap = 18;
  const footer = 26;
  const maxPitch = phone ? 22 : 34;
  const grid = gridLayout(days);
  const weekOf = new Map<number, number>();
  for (const c of grid.cells) weekOf.set(c.index, c.col);
  const weeks = Math.max(1, grid.cols);
  const availW = Math.max(1, w - pad * 2 - labelW);
  // The biggest cells that fit; with a tie, fewer bands wins. A band layout taller than the width allows is skipped on a phone.
  let best: { bands: number; pitch: number; height: number } | null = null;
  for (let bands = 1; bands <= 4; bands++) {
    const cols = Math.ceil(weeks / bands);
    const pitch = Math.min(availW / cols, maxPitch);
    const height = pad + labelTop + 7 * bands * pitch + (bands - 1) * bandGap + footer + pad;
    if (pitch < (phone ? 10 : 12)) continue;
    // A layout may not stand taller than the stage's width allows, so a phone never gets a tall skinny year.
    if (height > (phone ? w * 1.6 : w * 0.8)) continue;
    if (!best || pitch > best.pitch + 0.5) best = { bands, pitch, height };
  }
  // Nothing fits even at the smallest size: one band, drawn at its minimum and left to scroll the page.
  if (!best) {
    const pitch = Math.max(8, availW / weeks);
    best = { bands: 1, pitch, height: pad + labelTop + 7 * pitch + footer + pad };
  }
  const { bands, pitch } = best;
  const board = calendarBoard(days, bands, weekOf, weeks);
  const gridW = board.cols * pitch;
  const x0 = pad + labelW + (availW - gridW) / 2 + pitch / 2;
  const y0 = pad + labelTop + pitch / 2;
  const height = pad + labelTop + 7 * bands * pitch + (bands - 1) * bandGap + footer + pad;
  const labels: BoardLabel[] = [];
  for (let band = 0; band < bands; band++) {
    const top = y0 + band * (7 * pitch + bandGap) - pitch / 2;
    for (const [row, text] of [
      [1, 'Mon'],
      [3, 'Wed'],
      [5, 'Fri'],
    ] as const) {
      labels.push({ text, kind: 'weekday', x: pad, y: top + row * pitch + pitch / 2 + 4 });
    }
  }
  // Month names sit above the first week that starts a month.
  const seen = new Set<string>();
  for (const c of grid.cells) {
    const day = days[c.index]!.day;
    const ym = day.slice(0, 7);
    const dom = Number(day.slice(8, 10));
    if (dom > 7 || seen.has(ym)) continue;
    seen.add(ym);
    const col = c.col % board.cols;
    const band = Math.floor(c.col / board.cols);
    if (band >= bands) continue;
    const month = Number(day.slice(5, 7)) - 1;
    labels.push({ text: MONTHS[month] ?? '', kind: 'month', x: x0 - pitch / 2 + col * pitch, y: y0 - pitch / 2 + band * (7 * pitch + bandGap) - 5 });
  }
  return { board, pitchX: pitch, pitchY: pitch, x0, y0, bandGap, fill: 0.78, labels, footer, width: w, height };
}

function rowsLayout(days: UsageDay[], w: number, phone: boolean): BoardLayout {
  const pad = phone ? 8 : 12;
  const footer = 26;
  const n = Math.max(1, days.length);
  const availW = Math.max(1, w - pad * 2);
  const maxH = phone ? 520 : 420;
  const maxCell = phone ? 96 : 132;
  // The layout with the largest cells that keeps the whole range within the height limit.
  let best: { cols: number; cellW: number; cellH: number } | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const cellW = Math.min(availW / cols, maxCell);
    const cellH = cellW;
    const height = Math.ceil(n / cols) * cellH + pad * 2 + footer;
    if (height > maxH && cols < n) continue;
    if (!best || cellW >= best.cellW) best = { cols, cellW, cellH };
  }
  const chosen = best ?? { cols: n, cellW: availW / n, cellH: availW / n };
  const board = rowsBoard(days, chosen.cols);
  const rows = board.rows;
  const x0 = pad + (availW - board.cols * chosen.cellW) / 2 + chosen.cellW / 2;
  const y0 = pad + chosen.cellH / 2;
  const height = rows * chosen.cellH + pad * 2 + footer;
  return { board, pitchX: chosen.cellW, pitchY: chosen.cellH, x0, y0, bandGap: 0, fill: 0.8, labels: [], footer, width: w, height };
}

/** Centre of a cell on the stage, in pixels. */
export function cellCentre(l: BoardLayout, col: number, row: number): { x: number; y: number } {
  const band = l.board.kind === 'calendar' ? Math.floor(row / l.board.bandRows) : 0;
  return { x: l.x0 + col * l.pitchX, y: l.y0 + row * l.pitchY + band * l.bandGap };
}

/** Centre of the cell at a path step. */
export function stepCentre(l: BoardLayout, step: number): { x: number; y: number } {
  const cell = pathCell(l.board, step);
  return cellCentre(l, cell % l.board.cols, Math.floor(cell / l.board.cols));
}

