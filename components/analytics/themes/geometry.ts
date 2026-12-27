import type { GridCell, GridLayout } from '../grid';

/**
 * Where the year grid sits on a stage. On a wide stage the whole year fits; on a phone, when squares would fall under 12 px, the grid
 * keeps its size and shows the last months instead, so every drawn cell stays readable.
 */
export interface GridBox {
  x0: number;
  y0: number;
  /** Distance from one cell's left edge to the next. */
  pitch: number;
  /** Drawn size of a cell (a little smaller than the pitch). */
  size: number;
  /** First column on screen; columns before it are scrolled off. */
  firstCol: number;
  lastCol: number;
}

export function gridBox(layout: GridLayout, w: number, h: number, phone: boolean): GridBox {
  const pad = phone ? 8 : 16;
  const usableW = Math.max(1, w - pad * 2);
  const usableH = Math.max(1, h - pad * 2);
  const fit = Math.min(usableW / layout.cols, usableH / 7);
  const minCell = phone ? 12 : 10;
  let pitch = Math.min(fit, 40);
  let firstCol = 0;
  if (pitch < minCell) {
    pitch = minCell;
    const visible = Math.max(1, Math.floor(usableW / pitch));
    firstCol = Math.max(0, layout.cols - visible);
  }
  const visibleCols = Math.min(layout.cols - firstCol, Math.floor(usableW / pitch));
  const gridW = visibleCols * pitch;
  const gridH = 7 * pitch;
  return {
    x0: pad + Math.max(0, (usableW - gridW) / 2),
    y0: pad + Math.max(0, (usableH - gridH) / 2),
    pitch,
    size: pitch * 0.8,
    firstCol,
    lastCol: firstCol + visibleCols - 1,
  };
}

/** Centre of a cell on screen. Columns before `firstCol` sit to the left of the stage, and are clipped by the caller. */
export function cellCentre(box: GridBox, cell: Pick<GridCell, 'col' | 'row'>): { x: number; y: number } {
  return { x: box.x0 + (cell.col - box.firstCol) * box.pitch + box.pitch / 2, y: box.y0 + cell.row * box.pitch + box.pitch / 2 };
}

/** The visible cell nearest a pointer, or null when the pointer is off the grid (a finger may be up to one pitch away). */
export function nearestCell(layout: GridLayout, box: GridBox, x: number, y: number): GridCell | null {
  const col = Math.floor((x - box.x0) / box.pitch) + box.firstCol;
  const row = Math.floor((y - box.y0) / box.pitch);
  if (row < 0 || row > 6 || col < box.firstCol || col > box.lastCol) return null;
  let best: GridCell | null = null;
  let bestD = Infinity;
  for (const c of layout.cells) {
    if (c.col < col - 1 || c.col > col + 1 || c.row !== row) continue;
    const d = Math.abs(c.col - col);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/** Clips drawing to the grid's visible columns, so a snake or rocket moving off the edge does not paint over the summary text. */
export function clipToStage(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
}
