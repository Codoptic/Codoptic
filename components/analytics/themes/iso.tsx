'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { gridLayout, formatInt, formatShort, type GridCell } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { ball, dayLabel, easeOut, glow, noise, shade, shadow } from './paint';
import { useStage, type Frame } from './useStage';

/**
 * Isometric Skyline. A city on a street grid, one block for each day. A busy day is a tower: its height is its strength and its
 * faces are stacked by kind. Lit windows are the day's replies and switch on one by one as the tower rises. Quiet days are low plots
 * with grass or a tree. Cars run along the streets, and the moon (or the sun by day) hangs above the haze. Drawn back to front.
 */

/** Smallest stage height on the desktop, and the smallest a phone gets. */
const MIN_H = 320;
const MIN_H_PHONE = 240;
/** Tallest tower and aerial, in tile widths. */
const TOWER_TILES = 2.2;
const AERIAL_TILES = 0.8;

/** Where each day sits on the screen and how big the city is for this stage. */
export interface IsoLayout {
  cells: GridCell[];
  /** Bands: a year on a phone folds into two stacked boards. */
  bands: number;
  perBand: number;
  /** Width and height of one tile on the screen. */
  tw: number;
  th: number;
  /** Screen point of the tile at column 0, row 0 of band 0. */
  x0: number;
  y0: number;
  /** Vertical distance from one band to the next. */
  bandStep: number;
  /** Space above the top band, for the tallest tower. */
  towerMax: number;
  /** The height the picture needs without the minimum. */
  natural: number;
  /** The stage height this layout is drawn at. */
  height: number;
  /** Extra space above and below when the stage is taller than the picture needs. */
  oy: number;
  weeks: number;
}

export function layoutIso(days: UsageDay[], w: number, phone: boolean): IsoLayout {
  const grid = gridLayout(days);
  const weeks = Math.max(1, grid.cols);
  const bands = phone && weeks > 30 ? 2 : 1;
  const perBand = Math.ceil(weeks / bands);
  const pad = phone ? 8 : 14;
  const footer = 28;
  const availW = Math.max(1, w - pad * 2);
  // The diamond's width is (perBand + 6) columns of half a tile each, plus one tile: the whole board fills the width.
  const maxTw = phone ? 44 : 110;
  // The largest tile that fills the width and keeps the picture within the height the Mac and phone allow.
  const maxH = phone ? availW * 1.6 : 520;
  const measure = (tw: number) => {
    const th = tw * 0.5;
    const towerMax = tw * (TOWER_TILES + AERIAL_TILES) + tw * 0.2;
    const ext = (perBand + 5) * (th / 2) + th;
    const gap = towerMax * 0.8;
    return { th, towerMax, ext, gap, natural: pad + towerMax + bands * ext + (bands - 1) * gap + footer + pad };
  };
  let tw = Math.min(maxTw, (2 * availW) / (perBand + 8));
  while (tw > 6 && measure(tw).natural > maxH) tw -= 1;
  const { th, towerMax, ext, gap, natural } = measure(tw);
  const bandStep = ext + gap;
  const minH = phone ? MIN_H_PHONE : MIN_H;
  const height = Math.max(minH, natural);
  const oy = (height - natural) / 2;
  const x0 = w / 2 - ((perBand - 7) * tw) / 4;
  const y0 = pad + towerMax + th / 2;
  return { cells: grid.cells, bands, perBand, tw, th, x0, y0, bandStep, towerMax, natural, height, oy, weeks };
}

/** Screen point of a ground position (column, row, band), at the centre of its tile. */
function project(L: IsoLayout, col: number, row: number, band: number): { x: number; y: number } {
  return { x: L.x0 + (col - row) * (L.tw / 2), y: L.y0 + (col + row) * (L.th / 2) + band * L.bandStep + L.oy };
}

function bandOf(L: IsoLayout, col: number): { band: number; c: number } {
  const band = Math.floor(col / L.perBand);
  return { band, c: col - band * L.perBand };
}

/** Screen point of a day's tile centre. */
export function isoCellPoint(L: IsoLayout, cell: Pick<GridCell, 'col' | 'row'>) {
  const { band, c } = bandOf(L, cell.col);
  return project(L, c, cell.row, band);
}

/** How tall a day's tower is at full growth: its strength, from a low plot to the tallest tower. */
function towerHeight(L: IsoLayout, level: number): number {
  return (0.12 + 0.88 * level) * L.tw * TOWER_TILES;
}

/** The kind with the most tokens that day, for the roof. */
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
  lane: number;
  band: number;
  offset: number;
  speed: number;
  dir: 1 | -1;
  colour: string;
}

/** Cars on the streets: the street rows sit between the block rows (row k minus half), so they never sit inside a tower. */
function carsFor(L: IsoLayout, dark: boolean): Car[] {
  const out: Car[] = [];
  const palette = dark ? ['#ffd166', '#ff7fb0', '#6ec6ff', '#eceef6', '#8fd16a'] : ['#1f3fe0', '#b0246b', '#7a5600', '#12141c', '#3c7a1c'];
  const per = Math.max(2, Math.round(L.perBand / 8));
  for (let band = 0; band < L.bands; band++) {
    for (const lane of [1, 3, 5]) {
      for (let i = 0; i < per; i++) {
        const k = band * 100 + lane * 10 + i;
        out.push({
          lane: lane - 0.5,
          band,
          offset: noise(k * 3.7) * (L.perBand + 1),
          speed: 0.6 + noise(k * 1.9) * 0.9,
          dir: lane % 2 ? 1 : -1,
          colour: palette[k % palette.length]!,
        });
      }
    }
  }
  return out;
}

interface Prepared {
  L: IsoLayout;
  dayAt: Int32Array;
  kinds: string[];
  cars: Car[];
  strength: Uint8Array;
  /** A stable token for this data and width, so the picked tower can be found. */
  maxTokens: number;
}

function prepare(days: UsageDay[], w: number, phone: boolean, dark: boolean, kinds: string[]): Prepared {
  const L = layoutIso(days, w, phone);
  const dayAt = new Int32Array(L.weeks * 7).fill(-1);
  for (const c of L.cells) dayAt[c.col * 7 + c.row] = c.index;
  // By quarters of the active days, as on GitHub, so one very busy day does not flatten the rest.
  const active = days.map((d) => d.tokens).filter((t) => t > 0).sort((a, b) => a - b);
  const quarter = (k: number) => active[Math.floor((active.length - 1) * k)] ?? 0;
  const bounds = [quarter(0.25), quarter(0.5), quarter(0.75)];
  const strength = new Uint8Array(days.length);
  for (let i = 0; i < days.length; i++) strength[i] = 1 + bounds.filter((b) => days[i]!.tokens > b).length;
  return { L, dayAt, kinds, cars: carsFor(L, dark), strength, maxTokens: active[active.length - 1] ?? 0 };
}

/** Full diamond of a tile at a ground centre. */
function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, hw: number, hh: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - hh);
  ctx.lineTo(x + hw, y);
  ctx.lineTo(x, y + hh);
  ctx.lineTo(x - hw, y);
  ctx.closePath();
}

/** Front faces of a block between two heights above its base, lit on the left. */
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

function drawTower(ctx: CanvasRenderingContext2D, p: Prepared, index: number, day: UsageDay, x: number, y: number, grow: number, dark: boolean, t: number, p01: number) {
  const { L } = p;
  const level = p.strength[index]! / 4;
  const H = towerHeight(L, level) * grow;
  const fw = L.tw * 0.3;
  const fh = L.tw * 0.15;
  const top = dominantKind(day);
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
  // Roof: the top diamond, one lit shade lighter than the day's kind.
  const roof = kindHue(top, dark);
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
  // Windows: a grid on each face. Each one switches on when a fixed threshold passes, so they come on one by one.
  if (H > L.tw * 0.5) {
    const risen = easeOut(Math.min(1, Math.max(0, (grow - 0.6) / 0.4)));
    const litFrac = Math.min(0.95, level * 0.9) * (p01 > 0 && p01 < 1 ? Math.min(1, Math.max(0, (p01 - 0.45) / 0.4)) : 1) * risen;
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
  // Aerial and its blinking light on the busiest days.
  if (level >= 0.66 && grow > 0.9) {
    const ax = x;
    const ay = y - H - fh;
    const hgt = L.tw * AERIAL_TILES;
    ctx.strokeStyle = dark ? '#c8cde0' : '#4a5168';
    ctx.lineWidth = Math.max(1, L.tw * 0.03);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax, ay - hgt);
    ctx.stroke();
    const blink = 0.5 + 0.5 * Math.sin(t * 4 + index);
    glow(ctx, ax, ay - hgt, L.tw * 0.8, '#ff4d6d', 0.5 * blink);
    ctx.fillStyle = blink > 0.4 ? '#ff5f7c' : '#7a2b3a';
    ctx.beginPath();
    ctx.arc(ax, ay - hgt, Math.max(1.4, L.tw * 0.05), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawTree(ctx: CanvasRenderingContext2D, L: IsoLayout, x: number, y: number, dark: boolean) {
  const r = L.tw * 0.2;
  ctx.fillStyle = dark ? '#5a3d28' : '#7b5a3a';
  ctx.fillRect(x - r * 0.12, y - r * 0.2, r * 0.24, r * 0.9);
  ball(ctx, x, y - r * 0.9, r, dark ? '#3fb37a' : '#3c9a5a');
}

function drawCar(ctx: CanvasRenderingContext2D, L: IsoLayout, car: Car, x: number, y: number, dark: boolean) {
  const angle = Math.atan2(L.th / 2, L.tw / 2) * car.dir;
  const cw = L.tw * 0.5;
  const chh = L.tw * 0.22;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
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

/** Position of a car on its lane at time t (seconds). */
function carPos(L: IsoLayout, car: Car, t: number): { col: number; row: number } {
  const span = L.perBand + 1;
  const along = ((car.offset + car.dir * t * car.speed * 1.2) % span + span) % span;
  return { col: along - 0.5, row: car.lane };
}

interface Item {
  depth: number;
  draw: (ctx: CanvasRenderingContext2D) => void;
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

  // Ground: the slab under the city, with its dark edge, then streets and blocks.
  const street = dark ? '#343b56' : '#aab4cb';
  const edge = dark ? '#090b13' : '#a9b2c8';
  const corners = (band: number) => [
    project(L, -0.5, -0.5, band),
    project(L, L.perBand - 0.5, -0.5, band),
    project(L, L.perBand - 0.5, 6.5, band),
    project(L, -0.5, 6.5, band),
  ];
  const depth = L.tw * 0.3;
  for (let band = 0; band < L.bands; band++) {
    const cs = corners(band);
    ctx.fillStyle = edge;
    ctx.beginPath();
    ctx.moveTo(cs[0]!.x, cs[0]!.y);
    for (const c of cs.slice(1)) ctx.lineTo(c.x, c.y + depth);
    for (const c of [...cs].reverse()) ctx.lineTo(c.x, c.y + depth);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = street;
    ctx.beginPath();
    ctx.moveTo(cs[0]!.x, cs[0]!.y);
    for (const c of cs.slice(1)) ctx.lineTo(c.x, c.y);
    ctx.closePath();
    ctx.fill();
  }
  const hw = L.tw * 0.33;
  const hh = L.th * 0.33;
  const blockOf = (col: number, row: number) => {
    const { band, c } = bandOf(L, col);
    return project(L, c, row, band);
  };
  for (let col = 0; col < L.weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      const q = blockOf(col, row);
      const isOn = index >= 0 && days[index]!.tokens > 0;
      const quiet = index >= 0 && !isOn;
      ctx.fillStyle = isOn ? (dark ? '#262c44' : '#eef2f9') : quiet ? (dark ? '#2f6446' : '#a9dc92') : dark ? '#171b2c' : '#d6dded';
      diamond(ctx, q.x, q.y, hw, hh);
      ctx.fill();
      // Light pools on the streets, at the corners of every few blocks, on dark nights.
      if (dark && col % 5 === 0 && row === 0) {
        const corner = project(L, col - 0.5, -0.5, bandOf(L, col).band);
        glow(ctx, corner.x, corner.y, L.tw * 2.2, '#ffd58a', 0.34);
      }
    }
  }
  // Soft shadows, cast towards the right and down, under every tower and tree; drawn before any solid thing so none lands on top.
  const shadowOf = (col: number, row: number, height: number) => {
    const q = blockOf(col, row);
    shadow(ctx, q.x + height * 0.35, q.y + height * 0.12 + L.th * 0.1, L.tw * (0.5 + height / (L.tw * 2.5)), dark ? 0.45 : 0.18, L.th * 0.7);
  };
  for (let col = 0; col < L.weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      if (index < 0) continue;
      const day = days[index]!;
      const grow = growOf(p, col, L.weeks);
      if (day.tokens > 0) shadowOf(col, row, towerHeight(L, prep.strength[index]! / 4) * grow);
      else if (noise(index) > 0.5) shadowOf(col, row, L.tw * 0.25);
    }
  }

  // Everything that stands: towers, trees and cars, back to front.
  const items: Item[] = [];
  for (let col = 0; col < L.weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const index = prep.dayAt[col * 7 + row] ?? -1;
      if (index < 0) continue;
      const day = days[index]!;
      const { band, c } = bandOf(L, col);
      const q = project(L, c, row, band);
      const depth = band * 1000 + c + row;
      if (day.tokens > 0) {
        const grow = growOf(p, col, L.weeks);
        items.push({ depth, draw: (cx) => drawTower(cx, prep, index, day, q.x, q.y, grow, dark, t, p) });
      } else if (noise(index) > 0.5) {
        items.push({ depth, draw: (cx) => drawTree(cx, L, q.x, q.y, dark) });
      }
    }
  }
  if (!preview) {
    for (const car of prep.cars) {
      const pos = carPos(L, car, t);
      const q = project(L, pos.col, pos.row, car.band);
      items.push({ depth: car.band * 1000 + pos.col + pos.row + 0.4, draw: (cx) => drawCar(cx, L, car, q.x, q.y, dark) });
    }
  }
  items.sort((a, b) => a.depth - b.depth);
  for (const it of items) it.draw(ctx);

  if (picked !== null && days[picked]) {
    const cell = L.cells.find((c) => c.index === picked);
    if (cell) {
      const q = isoCellPoint(L, cell);
      ctx.strokeStyle = ink.accent;
      ctx.lineWidth = 2;
      diamond(ctx, q.x, q.y, hw + 1, hh + 1);
      ctx.stroke();
      if (!preview) {
        const topY = q.y - towerHeight(L, prep.strength[picked]! / 4) - L.tw * 0.3;
        dayLabel(ctx, `${days[picked]!.day}: ${formatInt(days[picked]!.tokens)} tokens`, q.x, topY, w, ink);
      }
    }
  }

  if (!preview) {
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    const total = days.reduce((s, d) => s + d.tokens, 0);
    const active = days.filter((d) => d.tokens > 0).length;
    ctx.fillText(`Used ${formatShort(total)} tokens`, 14, h - 15);
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.muted;
    ctx.textAlign = 'right';
    ctx.fillText(`${active} of ${days.length} active ${days.length === 1 ? 'day' : 'days'}`, w - 14, h - 15);
    ctx.textAlign = 'left';
  }
}

/** Growth of a column during the enter animation: towers rise in a wave from the left. */
function growOf(p: number, col: number, weeks: number): number {
  if (p >= 1) return 1;
  return Math.max(0, Math.min(1, (p * 1.4 - (col / Math.max(1, weeks)) * 0.4) / 0.4));
}

function IsoStage({ report, dark, reduced, phone, picked, onPick, replayToken, preview }: StageProps) {
  const days = report.days;
  const kinds = useMemo(() => Object.keys(report.days.reduce<Record<string, number>>((acc, d) => {
    for (const [k, v] of Object.entries(d.byKind)) if (typeof v === 'number' && v > 0) acc[k] = 1;
    return acc;
  }, {})), [report.days]);
  const cache = useRef<{ w: number; phone: boolean; dark: boolean; days: UsageDay[]; prep: Prepared } | null>(null);
  const prepFor = (w: number): Prepared => {
    const c = cache.current;
    if (c && c.w === w && c.phone === phone && c.dark === dark && c.days === days) return c.prep;
    const prep = prepare(days, w, phone, dark, kinds);
    cache.current = { w, phone, dark, days, prep };
    return prep;
  };
  const heightFor = useCallback((w: number) => layoutIso(days, w, phone).height, [days, phone]);

  const drawStage = useCallback(
    (f: Frame) => drawFrame(prepFor(f.w), days, picked, f),
    // prepFor reads the cache; the data, the phone layout, the colours and the picked day are what change the picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, picked, phone, dark, kinds],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs: phone ? 3200 : 4200, idle: true, reduced, replayToken, dark, phone, preview, draw: drawStage });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const prep = prepFor(size.current.w);
    const L = prep.L;
    let best: GridCell | null = null;
    let bestD = Infinity;
    for (const c of L.cells) {
      if (c.tokens <= 0) continue;
      const q = isoCellPoint(L, c);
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
