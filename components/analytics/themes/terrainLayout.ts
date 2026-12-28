import type { UsageDay, UsageKind } from '@/lib/analytics/types';
import { MONTHS } from '../dates';
import { gridLayout } from '../grid';

/**
 * The shape of Synthwave Terrain, without three.js, so the 2D fallback and the tests can use it too.
 *
 * Columns are weekdays (seven across, Sunday first) and rows are weeks, so the flight runs forward through time. A short range is
 * folded the same way and centred in at least `MIN_ROWS` rows, so there is road to fly over. Each day is a ridge whose height is its
 * use against the busiest day; an empty day is flat ground.
 */

export const TERRAIN_COLS = 7;
export const MIN_ROWS = 9;

/** Where the 2D fallback's camera sits: the nearest row is `NEAR` deep, the horizon is 40% down the stage. */
const NEAR = 1.4;
const HORIZON = 0.4;
/** A ridge of level 1 is this high in the fallback, in camera units. */
const FALLBACK_RIDGE = 0.72;
const PAD = 12;
/**
 * The lowest a used day stands, on the 0 to 1 scale, and how a day's use is scaled: a square root, so a day with a tenth of the
 * busiest day's tokens is still a clear ridge rather than a flat line. Empty days stay at 0.
 */
export const ACTIVE_FLOOR = 0.22;
export function ridgeLevel(cellLevel: number, active: boolean): number {
  if (!active) return 0;
  return ACTIVE_FLOOR + (1 - ACTIVE_FLOOR) * Math.sqrt(Math.min(1, Math.max(0, cellLevel)));
}

export interface TerrainLayout {
  rows: number;
  /** Row offset of the first week, so a short range sits in the middle of the road. */
  rowOffset: number;
  /** Per cell (row-major: row * 7 + col): index into `report.days`, or -1 for ground with no day. */
  dayAt: Int32Array;
  /** 0 to 1 per cell: a used day stands at least `ACTIVE_FLOOR` high, and the busiest day at 1 (see `ridgeLevel`). */
  level: Float32Array;
  /** The main kind of each cell's day. */
  kind: UsageKind[];
  max: number;
}

export function dominantKind(day: UsageDay): UsageKind {
  let best: UsageKind = 'other';
  let most = -1;
  for (const [kind, tokens] of Object.entries(day.byKind) as [UsageKind, number][]) {
    if (tokens > most) {
      best = kind;
      most = tokens;
    }
  }
  return best;
}

export function terrainLayout(days: UsageDay[]): TerrainLayout {
  const grid = gridLayout(days);
  const weeks = Math.max(1, grid.cols);
  const rows = Math.max(MIN_ROWS, weeks);
  const rowOffset = Math.floor((rows - weeks) / 2);
  const dayAt = new Int32Array(TERRAIN_COLS * rows).fill(-1);
  const level = new Float32Array(TERRAIN_COLS * rows);
  const kind: UsageKind[] = new Array<UsageKind>(TERRAIN_COLS * rows).fill('other');
  for (const cell of grid.cells) {
    const day = days[cell.index];
    const k = (cell.col + rowOffset) * TERRAIN_COLS + cell.row;
    dayAt[k] = cell.index;
    level[k] = ridgeLevel(cell.level, (day?.tokens ?? 0) > 0);
    if (day) kind[k] = dominantKind(day);
  }
  return { rows, rowOffset, dayAt, level, kind, max: grid.max };
}

/**
 * How far the flight has gone, in rows, when the picture is still (reduced motion): the busiest week sits in view, three rows ahead of
 * the camera, so the used days are near enough to read. Never beyond the end of the flight.
 */
/** The first week that has a used day, one week of road before it, so the flight opens on the use rather than on empty months. */
export function firstActiveScroll(layout: TerrainLayout): number {
  for (let row = 0; row < layout.rows; row += 1) {
    for (let col = 0; col < TERRAIN_COLS; col += 1) {
      if ((layout.level[row * TERRAIN_COLS + col] ?? 0) > 0) return Math.max(0, row - 1);
    }
  }
  return 0;
}

/** Camera depth for a scroll in rows. The flight starts three rows before the land. */
export function cameraZ(scroll: number): number {
  return 3 - scroll;
}

export function restScroll(layout: TerrainLayout): number {
  let best = 0;
  let row = 0;
  for (let k = 0; k < layout.level.length; k++) {
    if ((layout.level[k] ?? 0) > (layout.level[best] ?? 0)) {
      best = k;
      row = Math.floor(k / TERRAIN_COLS);
    }
  }
  return Math.min(Math.max(0, layout.rows - 4), Math.max(0, row - 3));
}

/** Index into the layout's cells for a column (weekday) and row (week within the layout). */
export function cellIndex(layout: TerrainLayout, col: number, row: number): number {
  return row * TERRAIN_COLS + col;
}

/** The cell a day sits in, or -1 when the day is not in the layout. */
export function cellOfDay(layout: TerrainLayout, dayIndex: number): number {
  for (let k = 0; k < layout.dayAt.length; k++) if (layout.dayAt[k] === dayIndex) return k;
  return -1;
}

/** Smooth step, used between cell centres so the ridges swell rather than step. */
export function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/**
 * Screen position of a point on the fallback's ground: `x` in cell units from the centre (-3.5 to 3.5), `depth` in rows from the
 * camera, `height` in levels. Nearer points are lower and wider on the stage.
 */
export function projectPoint(w: number, h: number, x: number, depth: number, height: number): { x: number; y: number } {
  const horizon = h * HORIZON;
  const bottom = h - PAD;
  const k = ((bottom - horizon) * NEAR) / 1;
  const kx = ((w / 2 - PAD) * NEAR) / (TERRAIN_COLS / 2 + 0.1);
  return {
    x: w / 2 + (x * kx) / depth,
    y: horizon + ((1 - height * FALLBACK_RIDGE) * k) / depth,
  };
}

export interface TerrainMonthMark {
  row: number;
  dayIndex: number;
  label: string;
}

/** The first day of each month, and the week it sits in, so the flight can be read without hovering every ridge. */
export function terrainMonthMarks(days: UsageDay[], layout: TerrainLayout): TerrainMonthMark[] {
  const marks: TerrainMonthMark[] = [];
  let last = '';
  days.forEach((day, dayIndex) => {
    const month = day.day.slice(0, 7);
    if (month === last) return;
    last = month;
    const k = cellOfDay(layout, dayIndex);
    if (k < 0) return;
    marks.push({ row: Math.floor(k / TERRAIN_COLS), dayIndex, label: MONTHS[Number(day.day.slice(5, 7)) - 1] ?? '' });
  });
  return marks;
}

/** Where a day's ridge top sits on the fallback stage, with the flight at `scroll` rows. */
export function projectDay(layout: TerrainLayout, dayIndex: number, w: number, h: number, scroll: number): { x: number; y: number } | null {
  const k = cellOfDay(layout, dayIndex);
  if (k < 0) return null;
  const col = k % TERRAIN_COLS;
  const row = Math.floor(k / TERRAIN_COLS);
  const x = col + 0.5 - TERRAIN_COLS / 2;
  const depth = NEAR + (row + 0.5 - scroll);
  return projectPoint(w, h, x, depth, layout.level[k] ?? 0);
}
