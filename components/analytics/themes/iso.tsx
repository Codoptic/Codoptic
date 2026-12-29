'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { gridLayout, formatInt, formatShort, type GridCell } from '../grid';
import { estMark } from '../figures';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { ball, dayLabel, easeOut, glow, noise, shade, shadow } from './paint';
import { useStage, type Frame } from './useStage';
import { monthSpan } from '../dates';

/**
 * Isometric Skyline. A city on a street grid, one block for each day. A busy day is a tower: its height is its strength and its
 * faces are stacked by kind, and its height follows the square root of its use against the busiest day, so a small day still stands
 * beside a big one. Lit windows are the day's replies and switch on one by one as the tower rises. Quiet days are flat, faint plots,
 * so the buildings carry the picture. A year folds into four districts of about fourteen weeks, set as a 2 by 2 city with an avenue
 * between them, named by their months and read clockwise from the back, where cars run and the light pools. Drawn back to front.
 * The picker's preview shows the last fourteen days, filling its height.
 */

const MIN_H = 320;
const MIN_H_PHONE = 240;
const TOWER_TILES = 2.8;
const AERIAL_TILES = 0.8;
/** Height of the picker's preview, in px. */
export const PREVIEW_H = 64;
const PREVIEW_DAYS = 14;
/** Tile height as a share of its width: a flatter angle, so the city's depth stays in the stage. */
const TH_RATIO = 0.42;
/** Avenue width between districts, in tiles. */
const AVENUE = 2;
/** Above this many weeks the range folds into four districts. */
const FOLD_WEEKS = 30;

export interface IsoLayout {
  cells: GridCell[];
  /** Districts across and down: 1 by 1, or 2 by 2 for a folded year. */
  dCols: number;
  dRows: number;
  /** Weeks in one district (columns of the district). */
  perD: number;
  /** Whole city in tiles, across (u) and down (v) once the districts are laid out. */
  U: number;
  V: number;
  tw: number;
  th: number;
  x0: number;
  y0: number;
  towerMax: number;
  natural: number;
  height: number;
  oy: number;
  weeks: number;
}

/** Districts run clockwise from the back of the city (top, right, bottom, left), so a reader can follow the year round it. */
const DISTRICT_SLOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

/** Where district `d` sits in the 2 by 2 city, as (across, down). */
export function districtSlot(d: number): readonly [number, number] {
  return DISTRICT_SLOTS[d % 4] ?? [0, 0];
}

/** Tile position of a day: its district and its place on the city, in tiles. */
export function isoTile(L: IsoLayout, col: number, row: number): { u: number; v: number; d: number } {
  const d = Math.floor(col / L.perD);
  const c = col - d * L.perD;
  const [dc, dr] = districtSlot(d);
  return { u: dc * (L.perD + (L.dCols > 1 ? AVENUE : 0)) + c, v: dr * (7 + (L.dRows > 1 ? AVENUE : 0)) + row, d };
}

export function layoutIso(days: UsageDay[], w: number, phone: boolean): IsoLayout {
  const grid = gridLayout(days);
  const weeks = Math.max(1, grid.cols);
  const fold = weeks > FOLD_WEEKS;
  const dCols = fold ? 2 : 1;
  const dRows = fold ? 2 : 1;
  const perD = fold ? Math.ceil(weeks / 4) : weeks;
  const U = dCols * perD + (dCols - 1) * (fold ? AVENUE : 0);
  const V = dRows * 7 + (dRows - 1) * (fold ? AVENUE : 0);
  const pad = phone ? 8 : 14;
  const footer = 28;
  const availW = Math.max(1, w - pad * 2);
  const maxH = phone ? availW * 1.6 : 520;
  const measure = (tw: number) => {
    const th = tw * TH_RATIO;
    const towerMax = tw * (TOWER_TILES + AERIAL_TILES) + tw * 0.2;
    const natural = pad + towerMax + ((U + V - 2) * th) / 2 + th + footer + pad;
    return { th, towerMax, natural };
  };
  // The city fills the width: its diagonal is (U + V) half tiles across.
  let tw = Math.min(phone ? 44 : 96, (2 * availW) / (U + V));
  while (tw > 6 && measure(tw).natural > maxH) tw -= 1;
  const { th, towerMax, natural } = measure(tw);
  const minH = phone ? MIN_H_PHONE : MIN_H;
  const height = Math.max(minH, natural);
  const oy = (height - natural) / 2;
  const x0 = w / 2 - ((U - V) * tw) / 4;
  const y0 = pad + towerMax + th / 2;
  return { cells: grid.cells, dCols, dRows, perD, U, V, tw, th, x0, y0, towerMax, natural, height, oy, weeks };
}

/** Screen point of a tile centre. */
function project(L: IsoLayout, u: number, v: number): { x: number; y: number } {
  return { x: L.x0 + (u - v) * (L.tw / 2), y: L.y0 + ((u + v) * L.th) / 2 + L.oy };
}

/** Screen point of a day's tile centre. */
export function isoCellPoint(L: IsoLayout, cell: Pick<GridCell, 'col' | 'row'>) {
  const t = isoTile(L, cell.col, cell.row);
  return project(L, t.u, t.v);
}

function towerHeight(L: IsoLayout, level: number): number {
  return level * L.tw * TOWER_TILES;
}

function dominantKind(day: UsageDay): string {
  let best = 'chat';
  let bestV = -1;
  for (const [k, v] of Object.entries(day.byKind)) {
    if (typeof v === 'number' && v > bestV) {
      best = k;
      bestV = v;
    }
  }
  return best;
}

interface Car {
  axis: 'u' | 'v';
  fixed: number;
  span: number;
  offset: number;
  speed: number;
  dir: 1 | -1;
  colour: string;
}

/** Cars on the avenues of a folded year, and on the street lanes of a single block. */
function carsFor(L: IsoLayout, dark: boolean): Car[] {
  const out: Car[] = [];
  const palette = dark ? ['#ffd166', '#ff7fb0', '#6ec6ff', '#eceef6', '#8fd16a'] : ['#1f3fe0', '#b0246b', '#7a5600', '#12141c', '#3c7a1c'];
  let k = 0;
  const add = (axis: 'u' | 'v', fixed: number, span: number, count: number) => {
    for (let i = 0; i < count; i++, k++) {
      out.push({ axis, fixed, span, offset: noise(k * 3.7) * span, speed: 0.6 + noise(k * 1.9) * 0.9, dir: k % 2 ? 1 : -1, colour: palette[k % palette.length]! });
    }
  };
  if (L.dCols > 1 || L.dRows > 1) {
    // Avenues: one across the middle of the vertical avenue, one along the horizontal avenue.
    add('v', L.perD + AVENUE / 2 - 0.5, L.V, 5);
    add('u', 7 + AVENUE / 2 - 0.5, L.U, 6);
  } else {
    for (const lane of [1, 3, 5]) add('u', lane - 0.5, L.U, Math.max(1, Math.round(L.U / 6)));
  }
  return out;
}

interface Prepared {
  L: IsoLayout;
  kinds: string[];
  cars: Car[];
  /** Tower height of each day, 0 to 1 of the tallest: 0 for a quiet day, 0.2 to 1 for a day with use (square root scale). */
  scale: Float32Array;
  /** Index into the days by (col, row), so a frame can find the day on a tile without a search. */
  dayAt: Int32Array;
  /** The first and last day (index) of each district, for its name. */
  districtSpan: Array<{ first: number; last: number } | undefined>;
}

function prepare(days: UsageDay[], w: number, phone: boolean, dark: boolean, kinds: string[]): Prepared {
  const L = layoutIso(days, w, phone);
  const dayAt = new Int32Array(L.weeks * 7).fill(-1);
  for (const c of L.cells) dayAt[c.col * 7 + c.row] = c.index;
  // The square root of each day's share of the busiest: a small day is still a clear building beside the big one.
  const busiest = days.reduce((m, d) => Math.max(m, d.tokens), 0);
  const scale = new Float32Array(days.length);
  for (let i = 0; i < days.length; i++) scale[i] = days[i]!.tokens > 0 && busiest > 0 ? 0.2 + 0.8 * Math.sqrt(days[i]!.tokens / busiest) : 0;
  // Cells come oldest first, so a district's first cell is its first day and its last cell is its last.
  const districtSpan: Array<{ first: number; last: number } | undefined> = [undefined, undefined, undefined, undefined];
  for (const c of L.cells) {
    const d = Math.floor(c.col / L.perD);
    if (d >= 4) continue;
    const span = districtSpan[d];
    districtSpan[d] = span ? { first: span.first, last: c.index } : { first: c.index, last: c.index };
  }
  return { L, kinds, cars: carsFor(L, dark), scale, dayAt, districtSpan };
}

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, hw: number, hh: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - hh);
  ctx.lineTo(x + hw, y);
  ctx.lineTo(x, y + hh);
  ctx.lineTo(x - hw, y);
  ctx.closePath();
}

function face(ctx: CanvasRenderingContext2D, x: number, y: number, fw: number, fh: number, from: number, to: number, side: 'l' | 'r', fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  if (side === 'l') {
    ctx.moveTo(x - fw, y - from);
    ctx.lineTo(x, y + fh - from);
    ctx.lineTo(x, y + fh - to);
    ctx.lineTo(x - fw, y - to);
  } else {
    ctx.moveTo(x, y + fh - from);
    ctx.lineTo(x + fw, y - from);
    ctx.lineTo(x + fw, y - to);
    ctx.lineTo(x, y + fh - to);
  }
  ctx.closePath();
  ctx.fill();
}

function drawTower(ctx: CanvasRenderingContext2D, p: Prepared, index: number, day: UsageDay, x: number, y: number, grow: number, dark: boolean, t: number, prog: number) {
  const { L } = p;
  const level = p.scale[index]!;
  const H = towerHeight(L, level) * grow;
  const fw = L.tw * 0.3;
  const fh = L.tw * 0.15;
  const roofKind = dominantKind(day);
  let from = 0;
  for (const k of p.kinds) {
    const share = ((day.byKind as Record<string, number | undefined>)[k] ?? 0) / Math.max(1, day.tokens);
    const seg = H * share;
    if (seg <= 0) continue;
    const col = kindHue(k, dark);
    face(ctx, x, y, fw, fh, from, from + seg, 'l', shade(col, 0.14));
    face(ctx, x, y, fw, fh, from, from + seg, 'r', shade(col, -0.24));
    from += seg;
  }
  const roof = kindHue(roofKind, dark);
  ctx.fillStyle = shade(roof, 0.3);
  ctx.beginPath();
  ctx.moveTo(x, y - fh - H);
  ctx.lineTo(x + fw, y - H);
  ctx.lineTo(x, y + fh - H);
  ctx.lineTo(x - fw, y - H);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = shade(roof, 0.55, 0.8);
  ctx.lineWidth = 1;
  ctx.stroke();
  if (H > L.tw * 0.5) {
    const risen = easeOut(Math.min(1, Math.max(0, (grow - 0.6) / 0.4)));
    const litFrac = Math.min(0.95, level * 0.9) * (prog > 0 && prog < 1 ? Math.min(1, Math.max(0, (prog - 0.45) / 0.4)) : 1) * risen;
    const ws = Math.max(1.8, L.tw * 0.11);
    const nW = Math.max(2, Math.min(4, Math.round((fw * 2) / (L.tw * 0.22))));
    const nR = Math.max(1, Math.min(8, Math.floor((H - L.tw * 0.25) / (L.tw * 0.26))));
    for (const side of [0, 1] as const) {
      for (let i = 0; i < nW; i++) {
        const u = (i + 0.5) / nW;
        for (let j = 0; j < nR; j++) {
          const v = L.tw * 0.18 + j * L.tw * 0.26;
          if (v > H - L.tw * 0.1) break;
          const hash = noise(index * 13.1 + side * 7.3 + i * 2.9 + j * 1.7);
          const px = side === 0 ? x - fw + fw * u : x + fw * u;
          const py = side === 0 ? y + fh * u - v : y + fh - fh * u - v;
          if (hash < litFrac) {
            ctx.fillStyle = dark ? '#ffd58a' : '#c07a10';
            ctx.globalAlpha = dark ? 0.92 : 0.5;
          } else {
            ctx.fillStyle = dark ? '#0e1122' : '#3a4a6a';
            ctx.globalAlpha = dark ? 0.55 : 0.28;
          }
          ctx.fillRect(px - ws / 2, py - ws / 2, ws, ws);
        }
      }
    }
    ctx.globalAlpha = 1;
  }
  if (level >= 0.7 && grow > 0.9) {
    const hgt = L.tw * AERIAL_TILES;
    ctx.strokeStyle = dark ? '#c8cde0' : '#4a5168';
    ctx.lineWidth = Math.max(1, L.tw * 0.03);
    ctx.beginPath();
    ctx.moveTo(x, y - H - fh);
    ctx.lineTo(x, y - H - fh - hgt);
    ctx.stroke();
    const blink = 0.5 + 0.5 * Math.sin(t * 4 + index);
    glow(ctx, x, y - H - fh - hgt, L.tw * 0.8, '#ff4d6d', 0.5 * blink);
    ctx.fillStyle = blink > 0.4 ? '#ff5f7c' : '#7a2b3a';
    ctx.beginPath();
    ctx.arc(x, y - H - fh - hgt, Math.max(1.4, L.tw * 0.05), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawCar(ctx: CanvasRenderingContext2D, L: IsoLayout, car: Car, x: number, y: number, dark: boolean) {
  const angle = car.axis === 'u' ? Math.atan2(L.th / 2, L.tw / 2) : Math.atan2(-L.th / 2, L.tw / 2);
  // A few days make large tiles, and a car half a tile long would be as big as a tower's roof.
  const cw = Math.min(L.tw * 0.42, 17);
  const chh = cw * 0.44;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(car.dir > 0 ? angle : angle + Math.PI);
  ctx.fillStyle = dark ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.18)';
  ctx.beginPath();
  ctx.roundRect(-cw / 2 + 1, -chh / 2 + 2, cw, chh, chh * 0.4);
  ctx.fill();
  ctx.fillStyle = car.colour;
  ctx.beginPath();
  ctx.roundRect(-cw / 2, -chh / 2, cw, chh, chh * 0.4);
  ctx.fill();
  if (dark) {
    ctx.fillStyle = '#fff1b8';
    ctx.beginPath();
    ctx.arc(cw / 2 - 1, -chh * 0.25, chh * 0.18, 0, Math.PI * 2);
    ctx.arc(cw / 2 - 1, chh * 0.25, chh * 0.18, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function carTile(car: Car, t: number): { u: number; v: number } {
  const along = ((car.offset + car.dir * t * car.speed * 1.2) % car.span + car.span) % car.span - 0.5;
  return car.axis === 'u' ? { u: along, v: car.fixed } : { u: car.fixed, v: along };
}

function drawSky(ctx: CanvasRenderingContext2D, w: number, h: number, dark: boolean, t: number) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  if (dark) {
    g.addColorStop(0, '#070a18');
    g.addColorStop(0.55, '#161c36');
    g.addColorStop(1, '#0c0e18');
  } else {
    g.addColorStop(0, '#b7d7ff');
    g.addColorStop(0.6, '#eaf3ff');
    g.addColorStop(1, '#f6f8fd');
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const mx = w * 0.84;
  const my = h * 0.16;
  const r = Math.max(10, Math.min(22, Math.min(w, h) * 0.05));
  if (dark) {
    for (let i = 0; i < 70; i++) {
      const sx = noise(i * 3.1) * w;
      const sy = noise(i * 7.7) * h * 0.6;
      const tw = 0.5 + 0.5 * Math.sin(t * 1.3 + i);
      ctx.fillStyle = `rgba(230,236,255,${0.25 + 0.55 * tw})`;
      ctx.fillRect(sx, sy, 1.5, 1.5);
    }
    glow(ctx, mx, my, r * 6, '#8fa8ff', 0.28);
    ball(ctx, mx, my, r, '#e9e7d8');
  } else {
    glow(ctx, mx, my, r * 7, '#ffe08a', 0.55);
    ball(ctx, mx, my, r, '#ffd166');
    for (let i = 0; i < 3; i++) {
      const cx = noise(i * 5.3 + 2) * w;
      const cy = h * (0.12 + noise(i * 2.1) * 0.25);
      glow(ctx, cx, cy, Math.max(30, w * 0.07), '#ffffff', 0.9, Math.max(14, w * 0.025));
    }
  }
}

function drawFrame(prep: Prepared, days: UsageDay[], picked: number | null, f: Frame) {
  const { ctx, w, h, p, t, dark, preview } = f;
  const { L } = prep;
  const ink = inkFor(dark);
  drawSky(ctx, w, h, dark, t);

  const street = dark ? '#343b56' : '#aab4cb';
  const edge = dark ? '#090b13' : '#a9b2c8';
  const depth = L.tw * 0.3;
  // The slab under the city, with its dark edge.
  const slab = [project(L, -0.5, -0.5), project(L, L.U - 0.5, -0.5), project(L, L.U - 0.5, L.V - 0.5), project(L, -0.5, L.V - 0.5)];
  ctx.fillStyle = edge;
  ctx.beginPath();
  ctx.moveTo(slab[0]!.x, slab[0]!.y);
  for (const c of slab.slice(1)) ctx.lineTo(c.x, c.y + depth);
  for (const c of [...slab].reverse()) ctx.lineTo(c.x, c.y + depth);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = street;
  ctx.beginPath();
  ctx.moveTo(slab[0]!.x, slab[0]!.y);
  for (const c of slab.slice(1)) ctx.lineTo(c.x, c.y);
  ctx.closePath();
  ctx.fill();

  const hw = L.tw * 0.33;
  const hh = L.th * 0.33;
  const weeks = L.weeks;
  // The city's blocks: a tile for each day, quiet or busy, and bare ground where no day falls.
  for (let col = 0; col < weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      if (index < 0) continue;
      const tile = isoTile(L, col, row);
      const q = project(L, tile.u, tile.v);
      const isOn = days[index]!.tokens > 0;
      // Plots stay calm: a faint tile for every day, a shade stronger for a day with use, so the buildings carry the picture.
      ctx.fillStyle = isOn ? (dark ? '#2a3150' : '#dfe5f1') : dark ? '#1b2033' : '#eef1f7';
      diamond(ctx, q.x, q.y, hw, hh);
      ctx.fill();
    }
  }
  // Districts: a kerb around each, and light pools on the avenue crossings.
  if (L.dCols > 1 || L.dRows > 1) {
    for (let d = 0; d < 4; d++) {
      const [dc, dr] = districtSlot(d);
      const du = dc * (L.perD + AVENUE);
      const dv = dr * (7 + AVENUE);
      const corners = [project(L, du - 0.5, dv - 0.5), project(L, du + L.perD - 0.5, dv - 0.5), project(L, du + L.perD - 0.5, dv + 6.5), project(L, du - 0.5, dv + 6.5)];
      ctx.strokeStyle = dark ? 'rgba(160,175,230,0.28)' : 'rgba(40,60,110,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(corners[0]!.x, corners[0]!.y);
      for (const c of corners.slice(1)) ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.stroke();
    }
    const cross = project(L, L.perD + AVENUE / 2 - 0.5, 7 + AVENUE / 2 - 0.5);
    glow(ctx, cross.x, cross.y, L.tw * 2.4, dark ? '#ffd58a' : '#ffffff', dark ? 0.32 : 0.5);
    for (let v = 0; v < L.V; v += 4) {
      const q = project(L, L.perD + AVENUE / 2 - 0.5, v);
      glow(ctx, q.x, q.y, L.tw * 1.6, dark ? '#ffd58a' : '#ffffff', dark ? 0.22 : 0.4);
    }
    for (let u = 0; u < L.U; u += 4) {
      const q = project(L, u, 7 + AVENUE / 2 - 0.5);
      glow(ctx, q.x, q.y, L.tw * 1.6, dark ? '#ffd58a' : '#ffffff', dark ? 0.22 : 0.4);
    }
  } else {
    for (let col = 0; col < weeks; col += 5) {
      const q = project(L, col - 0.5, -0.5);
      if (dark) glow(ctx, q.x, q.y, L.tw * 2.2, '#ffd58a', 0.34);
    }
  }
  // Soft shadows, cast right and down, under every tower.
  const shadowAt = (col: number, row: number, height: number) => {
    const tile = isoTile(L, col, row);
    const q = project(L, tile.u, tile.v);
    shadow(ctx, q.x + height * 0.35, q.y + height * 0.12 + L.th * 0.1, L.tw * (0.5 + height / (L.tw * 2.5)), dark ? 0.45 : 0.18, L.th * 0.7);
  };
  for (let col = 0; col < weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      if (index < 0) continue;
      const grow = growOf(p, col, weeks);
      if (days[index]!.tokens > 0) shadowAt(col, row, towerHeight(L, prep.scale[index]!) * grow);
    }
  }

  // Towers and cars, back to front by their tile (u + v).
  const items: { depth: number; draw: (c: CanvasRenderingContext2D) => void }[] = [];
  for (let col = 0; col < weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      if (index < 0) continue;
      const day = days[index]!;
      const tile = isoTile(L, col, row);
      const q = project(L, tile.u, tile.v);
      const depth = tile.u + tile.v;
      if (day.tokens > 0) {
        const grow = growOf(p, col, weeks);
        items.push({ depth, draw: (c) => drawTower(c, prep, index, day, q.x, q.y, grow, dark, t, p) });
      }
    }
  }
  if (!preview) {
    for (const car of prep.cars) {
      const at = carTile(car, t);
      const q = project(L, at.u, at.v);
      items.push({ depth: at.u + at.v + 0.5, draw: (c) => drawCar(c, L, car, q.x, q.y, dark) });
    }
  }
  items.sort((a, b) => a.depth - b.depth);
  for (const it of items) it.draw(ctx);

  // Written last of the city's words, so a district's name never covers it.
  let pickedLabel: { x: number; y: number; text: string } | null = null;
  if (picked !== null && days[picked]) {
    const cell = L.cells.find((c) => c.index === picked);
    if (cell) {
      const tile = isoTile(L, cell.col, cell.row);
      const q = project(L, tile.u, tile.v);
      ctx.strokeStyle = ink.accent;
      ctx.lineWidth = 2;
      diamond(ctx, q.x, q.y, hw + 1, hh + 1);
      ctx.stroke();
      const topY = q.y - towerHeight(L, prep.scale[picked]!) - L.tw * 0.3;
      pickedLabel = { x: q.x, y: topY, text: `${days[picked]!.day}: ${formatInt(days[picked]!.tokens)} tokens${estMark([days[picked]!])}` };
    }
  }

  // Each district is named by the months it covers, in clockwise order from the back, so the year reads round the city.
  if (L.dCols > 1 || L.dRows > 1) {
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let d = 0; d < 4; d++) {
      const span = prep.districtSpan[d];
      if (!span) continue;
      const [dc, dr] = districtSlot(d);
      const q = project(L, dc * (L.perD + AVENUE) - 0.5, dr * (7 + AVENUE) - 0.5);
      const text = monthSpan(days[span.first]?.day, days[span.last]?.day);
      const lx = q.x + 4;
      const ly = q.y - L.tw * 0.9;
      const tw = ctx.measureText(text).width + 14;
      ctx.fillStyle = ink.panel;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.roundRect(lx - 6, ly - 12, tw, 24, 6);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ink.rule;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = ink.text;
      ctx.fillText(text, lx, ly);
    }
  }
  if (pickedLabel) dayLabel(ctx, pickedLabel.text, pickedLabel.x, pickedLabel.y, w, ink);

  if (!preview) {
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    const total = days.reduce((s, d) => s + d.tokens, 0);
    const active = days.filter((d) => d.tokens > 0).length;
    ctx.fillText(`Used ${formatShort(total)} tokens${estMark(days)}`, 14, h - 15);
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.muted;
    ctx.textAlign = 'right';
    ctx.fillText(`${active} of ${days.length} active ${days.length === 1 ? 'day' : 'days'}`, w - 14, h - 15);
    ctx.textAlign = 'left';
  }
}

/** The picker's preview: the last fourteen days as towers that fill its height. */
function drawPreview(ctx: CanvasRenderingContext2D, days: UsageDay[], w: number, h: number, dark: boolean, t: number) {
  drawSky(ctx, w, h, dark, t);
  const pick = days.slice(-PREVIEW_DAYS);
  if (pick.length === 0) return;
  const active = pick.map((d) => d.tokens).filter((x) => x > 0).sort((a, b) => a - b);
  const top = active[active.length - 1] ?? 0;
  const pitch = (w - 12) / pick.length;
  const fw = pitch * 0.34;
  const base = h - 6;
  for (let i = 0; i < pick.length; i++) {
    const day = pick[i]!;
    const x = 6 + pitch * (i + 0.5);
    const level = top > 0 ? Math.sqrt(day.tokens / top) : 0;
    const H = day.tokens > 0 ? (0.2 + 0.8 * level) * (h - 14) : 0;
    if (H <= 0) {
      // A quiet day is a flat, faint plot.
      ctx.fillStyle = dark ? '#1b2033' : '#eef1f7';
      ctx.fillRect(x - pitch * 0.36, base - 2, pitch * 0.72, 3);
      continue;
    }
    shadow(ctx, x + fw * 0.6, base + 1, fw * 1.6, dark ? 0.45 : 0.2, 3);
    const kind = dominantKind(day);
    const col = kindHue(kind, dark);
    const left = shade(col, 0.14);
    const right = shade(col, -0.24);
    ctx.fillStyle = left;
    ctx.beginPath();
    ctx.moveTo(x - fw, base - fw * 0.5);
    ctx.lineTo(x, base - fw * 0.5 + fw * 0.5);
    ctx.lineTo(x, base + fw * 0.5 - H);
    ctx.lineTo(x - fw, base - fw * 0.5 - H + fw * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = right;
    ctx.beginPath();
    ctx.moveTo(x, base + fw * 0.5);
    ctx.lineTo(x + fw, base);
    ctx.lineTo(x + fw, base - H);
    ctx.lineTo(x, base + fw * 0.5 - H);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade(col, 0.3);
    ctx.beginPath();
    ctx.moveTo(x, base + fw * 0.5 - H - fw * 0.5);
    ctx.lineTo(x + fw, base - H);
    ctx.lineTo(x, base - fw * 0.5 - H + fw * 0.5);
    ctx.lineTo(x - fw, base - H - fw * 0.5);
    ctx.closePath();
    ctx.fill();
  }
}

/** Growth of a column during the enter animation: towers rise in a wave from the left. */
function growOf(p: number, col: number, weeks: number): number {
  if (p >= 1) return 1;
  return Math.max(0, Math.min(1, (p * 1.4 - (col / Math.max(1, weeks)) * 0.4) / 0.4));
}

function IsoStage({ report, dark, reduced, phone, picked, onPick, replayToken, preview }: StageProps) {
  const days = report.days;
  const kinds = useMemo(() => {
    const seen = new Set<string>();
    for (const d of days) for (const [k, v] of Object.entries(d.byKind)) if (typeof v === 'number' && v > 0) seen.add(k);
    return [...seen];
  }, [days]);
  const cache = useRef<{ w: number; phone: boolean; dark: boolean; days: UsageDay[]; prep: Prepared } | null>(null);
  const prepFor = (w: number): Prepared => {
    const c = cache.current;
    if (c && c.w === w && c.phone === phone && c.dark === dark && c.days === days) return c.prep;
    const prep = prepare(days, w, phone, dark, kinds);
    cache.current = { w, phone, dark, days, prep };
    return prep;
  };
  const heightFor = useCallback((w: number) => (preview ? PREVIEW_H : layoutIso(days, w, phone).height), [days, phone, preview]);

  const drawStage = useCallback(
    (f: Frame) => {
      if (f.preview) {
        drawPreview(f.ctx, days, f.w, f.h, f.dark, f.t);
        return;
      }
      drawFrame(prepFor(f.w), days, picked, f);
    },
    // prepFor reads the cache; the data, the phone layout, the colours and the picked day are what change the picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, picked, phone, dark, kinds],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs: phone ? 3200 : 4200, idle: true, reduced, replayToken, dark, phone, preview, draw: drawStage });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    if (preview) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const L = prepFor(size.current.w).L;
    let best: GridCell | null = null;
    let bestD = Infinity;
    for (const c of L.cells) {
      if (c.tokens <= 0) continue;
      const tile = isoTile(L, c.col, c.row);
      const q = project(L, tile.u, tile.v);
      const d = (q.x - x) ** 2 + (q.y - (y + L.tw * 0.2)) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD <= (L.tw * 0.9) ** 2) onPick(best.index);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Isometric skyline: one building for each day, taller for more use. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    />
  );
}

export const isoSkyline: AnalyticsTheme = {
  id: 'iso',
  name: 'Isometric Skyline',
  blurb: 'A night city, one building a day, lit where you worked',
  Stage: IsoStage,
  chart: { barRadius: 0, barEase: 'cubic-bezier(0.22, 1, 0.36, 1)', lineDash: [6, 3], lineGlow: false },
};
