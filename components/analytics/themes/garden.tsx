'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, formatShort } from '../grid';
import { estMark } from '../figures';
import { inkFor, mixHex } from '../palette';
import { spanWords } from '../dates';
import type { AnalyticsTheme, StageProps } from './types';
import { dayLabel, noise } from './paint';
import { useStage, type Frame } from './useStage';

/**
 * Pixel Garden. The whole picture is drawn on a grid of logical pixels and scaled up by a whole number of screen pixels, with smoothing
 * off, so every pixel is crisp. A day is a raised bed with a plant: a sprout, a young plant, a bud or a bloom, by its strength, each its
 * own 12 by 14 sprite. A day with no use is a flat, faint patch of soil. The garden starts at the first day with use (and never later
 * than the last eight weeks), and its footer says which days it shows. Beside the beds: a signpost, a watering can and a pond with a
 * fish. A gardener walks the path and a bee flies over the beds; the plants grow as the gardener passes. Petals drift from the blooms.
 * The picker's preview is the last eight days, in two rows, filling its height.
 */

const SPR_W = 12;
const SPR_H = 14;
/** A bed row: the plant, its soil and wooden edge. */
const CELL_H = SPR_H + 5;
/** The stone path between bed rows. */
const PATH = 4;
const ROW_STEP = CELL_H + PATH;
const SKY_MIN = 26;
/** Month names in the sky: 13 px, the smallest type the page uses, with room for June, July and Sept. */
export const GARDEN_MONTH_PX = 13;
export const GARDEN_MONTH_GAP = 36;
const DECOR_W = 40;
const FOOT_CSS = 44;
/** The tallest the picture may stand: a taller one gives the plants a larger pixel. */
const MAX_H = 800;
const MAX_H_PHONE = 520;
/** The garden never starts later than this many days before its end (eight weeks), so the last weeks are always shown. */
const FRAME_DAYS = 56;
const MIN_H = 260;
const MIN_H_PHONE = 240;
export const PREVIEW_H = 64;
const PREVIEW_DAYS = 8;

/** Sprite colours. `k` is the outline. Two or three shades per hue. */
const PAL: Record<string, string> = {
  k: '#14261a',
  G: '#1f6b33',
  g: '#3fa34d',
  L: '#8fdc6a',
  l: '#c4f0a6',
  y: '#ffe066',
  Y: '#e0a71e',
  o: '#ff9a3c',
  O: '#c9551c',
  r: '#f2554f',
  R: '#a8262e',
  p: '#ff9ccb',
  P: '#c44a86',
  v: '#b08cff',
  V: '#6b43b8',
  w: '#fbfbf6',
  W: '#c4c9d6',
  d: '#6b4a2a',
  D: '#8c6a3f',
};

/** Each stage of each species, 14 rows of 12 characters (row 13 sits on the soil). */
interface Species {
  name: string;
  kinds: string[];
  sprout: string[];
  young: string[];
  bud: string[];
  bloom: string[];
}

const SEED: string[] = [
  '............', '............', '............', '............', '............', '............', '............',
  '............', '............', '............', '............', '............', '....kDDk....', '....kdDk....',
];

const SPECIES: Species[] = [
  {
    name: 'Sunflower',
    kinds: ['chat'],
    sprout: ['............', '............', '............', '............', '............', '............', '............', '............', '......k.....', '.....kLk....', '....kLgLk...', '.....kGk....', '......G.....', '......G.....'],
    young: ['............', '............', '............', '............', '......k.....', '.....kgk....', '.....kGk....', '....kLgLk...', '....kLGLk...', '.....kGk....', '......G.....', '..kLgGgLk...', '...kLgGLk...', '......G.....'],
    bud: ['....kkkk....', '...kyyyyk...', '...kyYyYk...', '...kyYyyk...', '....kkkk....', '......g.....', '......G.....', '....kLgLk...', '....kLGLk...', '.....kGk....', '......G.....', '...kLgGLk...', '...kLgGLk...', '......G.....'],
    bloom: ['...kkkkkk...', '..kyyyyyyk..', '..kyoooyyk..', '.kyyoYYoyyk.', '..kyoooyyk..', '...kkkkkk...', '...kLGLk....', '......G.....', '...kLgGLk...', '......G.....', '..kLgGgLk...', '......G.....', '...kLgGLk...', '......G.....'],
  },
  {
    name: 'Tomato',
    kinds: ['helper'],
    sprout: ['............', '............', '............', '............', '............', '............', '............', '............', '............', '.....kgGk...', '....kgGgk...', '.....kGk....', '......G.....', '......G.....'],
    young: ['............', '............', '............', '............', '......k.....', '.....kgk....', '....kgGgk...', '...kgGLGgk..', '.....kGk....', '....kgGgk...', '......G.....', '...kgGLGk...', '..kgGgLGgk..', '......G.....'],
    bud: ['......k.....', '.....krrk...', '....krRrrk..', '....krrRrk..', '....kgGgk...', '.....kGk....', '...kgGLGk...', '.....G......', '..kgGgLGgk..', '......G.....', '...kgGLGk...', '..kgGgLGgk..', '......G.....', '......G.....'],
    bloom: ['...kwwwk....', '..kwYwwk....', '...kgGgk....', '..krRrrk....', '.krRrrRrk...', '.krrRRrrk...', '..kgGgk.....', '...kgGLGk...', '...kgGLGk...', '..kgGgLGgk..', '......G.....', '..kgGgLGgk..', '...kgGLGk...', '......G.....'],
  },
  {
    name: 'Tulip',
    kinds: ['research'],
    sprout: ['............', '............', '............', '............', '............', '............', '............', '............', '......k.....', '.....kLk....', '.....kGk....', '......G.....', '......G.....', '......G.....'],
    young: ['............', '............', '............', '............', '......k.....', '.....kLk....', '.....kGk....', '....kLGLk...', '....kGgGk...', '.....kGk....', '......G.....', '....kLGLk...', '...kLGGGLk..', '......G.....'],
    bud: ['....kkkk....', '...kpPpk....', '...kppPpk...', '....kPPk....', '.....kk.....', '.....kLk....', '.....kGk....', '....kLGLk...', '....kGgGk...', '.....kGk....', '......G.....', '....kLGLk...', '...kLGGGLk..', '......G.....'],
    bloom: ['...k....k...', '..kpk..kpk..', '..kppkkppk..', '..kPppppPk..', '...kPPPPk...', '....kkkk....', '.....kk.....', '......G.....', '....kLGLk...', '....kGgGk...', '.....kGk....', '....kLGLk...', '...kLGGGLk..', '......G.....'],
  },
  {
    name: 'Lettuce',
    kinds: ['check'],
    sprout: ['............', '............', '............', '............', '............', '............', '............', '............', '............', '....kLLk....', '...kLGGLk...', '...kGGGGk...', '...kGGGGk...', '............'],
    young: ['............', '............', '............', '............', '............', '............', '....kLLk....', '...kLLLLk...', '..kLlGglLk..', '...kLlgGLk..', '..kLlgGgLk..', '..kLLgGgLk..', '...kLGGGk...', '...kGGGGk...'],
    bud: ['............', '............', '............', '............', '....kwwk....', '...kwWwwk...', '..kLwwWwLk..', '..kLlwWlLk..', '..kLlgGglk..', '...kLgGLk...', '..kLLgGgLk..', '..kLLgGgLk..', '...kLGGGk...', '...kGGGGk...'],
    bloom: ['....kLLk....', '...kLlLLk...', '..kLlwwLlk..', '.kLlWwWwlLk.', '.kLlWwWwlLk.', '..kLlWwlLk..', '..kLLgGlLk..', '...kLgGLk...', '..kLLgGgLk..', '...kLgGLk...', '...kLGGGk...', '...kGGGGk...', '...kGGGGk...', '............'],
  },
  {
    name: 'Lavender',
    kinds: ['search', 'picture', 'voice', 'diagram', 'other'],
    sprout: ['............', '............', '............', '............', '............', '............', '............', '............', '............', '.....kGk....', '....kgGgk...', '...kgGgGgk..', '...kGGGGGk..', '......G.....'],
    young: ['............', '............', '............', '......k.....', '.....kvk....', '....kgGgk...', '...kgGgGgk..', '....kvVk....', '...kgGgGgk..', '.....kGk....', '...kgGgGgk..', '..kgGgGgGgk.', '...kGGGGGk..', '......G.....'],
    bud: ['............', '.....kk.....', '....kvvk....', '....kVvk....', '....kvVk....', '.....kk.....', '......G.....', '...kgGgGgk..', '....kGgk....', '....kgGgk...', '.....kGk....', '..kgGgGgGgk.', '...kGGGGGk..', '......G.....'],
    bloom: ['.....kk.....', '....kvvvk...', '...kvVvVvk..', '...kvvVvvk..', '...kvVvVvk..', '....kvvvk...', '.....kk.....', '......G.....', '...kgGgGgk..', '....kGgk....', '....kgGgk...', '.....kGk....', '..kgGgGgGgk.', '...kGGGGGk..'],
  },
];

/** One growth stage as the pixels it shows: the outline and shades, from its 14 rows. */
interface Pixel {
  x: number;
  y: number;
  c: string;
}

function toPixels(rows: string[]): Pixel[] {
  const out: Pixel[] = [];
  rows.forEach((line, y) => {
    for (let x = 0; x < SPR_W; x++) {
      const ch = line[x];
      if (ch && ch !== '.' && PAL[ch]) out.push({ x, y, c: PAL[ch]! });
    }
  });
  return out;
}

/** Stage 0 is the seed; 1 to 4 are sprout, young, bud and bloom, by strength. */
const STAGES: Pixel[][][] = SPECIES.map((s) => [toPixels(SEED), toPixels(s.sprout), toPixels(s.young), toPixels(s.bud), toPixels(s.bloom)]);

function speciesOf(kind: string): number {
  const i = SPECIES.findIndex((s) => s.kinds.includes(kind));
  return i < 0 ? SPECIES.length - 1 : i;
}

export interface GardenGrid {
  lp: number;
  gw: number;
  cols: number;
  rows: number;
  cw: number;
  /** Logical x where the beds start (after the decorations). */
  bedX: number;
}

/**
 * The bed grid for a stage width: plots across by range (fewer for a short range, so the plants stay big), and the largest pixel size
 * that keeps the whole picture within the height a stage may take. On a phone the plants are as big as the width allows.
 */
export function gardenGrid(days: UsageDay[], w: number, phone = false): GardenGrid {
  const count = Math.max(1, days.length);
  const short = count <= 7;
  const target = short ? count : count <= 30 ? (phone ? 5 : 10) : count <= 90 ? 20 : 40;
  const start = Math.max(1, Math.floor(w / (short ? (phone ? 150 : 200) : phone ? 180 : 240)));
  const plot = (gw: number) => {
    const decor = gw >= 180 ? DECOR_W : 0;
    const avail = gw - decor - 8;
    return { decor, avail };
  };
  for (let lp = start; lp >= 1; lp--) {
    const gw = Math.max(40, Math.floor(w / lp));
    const { decor, avail } = plot(gw);
    const colsMax = Math.max(1, Math.floor(avail / (SPR_W + 4)));
    const first = Math.max(1, Math.min(count, target, colsMax));
    for (let cols = first; cols >= 1; cols--) {
      const rows = Math.ceil(count / cols);
      const height = (SKY_MIN + 9 + rows * ROW_STEP + 14) * lp + FOOT_CSS;
      if (height <= (phone ? MAX_H_PHONE : MAX_H) || lp === 1) {
        const cw = Math.min(40, Math.floor(avail / cols));
        return { lp, gw, cols, rows, cw, bedX: decor + 4 };
      }
    }
  }
  return { lp: 1, gw: Math.max(40, w), cols: 1, rows: count, cw: 18, bedX: 4 };
}

const MONTH = new Intl.DateTimeFormat('en-AU', { month: 'short', timeZone: 'UTC' });

/** The first plot of each month, so the beds can be read without hovering every plant. */
export function gardenMonthMarks(days: UsageDay[]): Array<{ index: number; label: string }> {
  const marks: Array<{ index: number; label: string }> = [];
  let last = '';
  days.forEach((day, index) => {
    const month = day.day.slice(0, 7);
    if (month === last) return;
    last = month;
    marks.push({ index, label: MONTH.format(new Date(`${day.day}T00:00:00Z`)) });
  });
  return marks;
}

/** Where the garden starts in `days`: its first day with use, or the last eight weeks when that is later. */
export function gardenFrom(days: UsageDay[]): number {
  const latest = Math.max(0, days.length - FRAME_DAYS);
  const first = days.findIndex((d) => d.tokens > 0);
  return first < 0 ? latest : Math.min(first, latest);
}

interface Prepared {
  days: UsageDay[];
  grid: GardenGrid;
  species: Uint8Array;
  stage: Uint8Array;
}

function prepare(days: UsageDay[], w: number, phone: boolean): Prepared {
  const grid = gardenGrid(days, w, phone);
  const active = days.map((d) => d.tokens).filter((t) => t > 0).sort((a, b) => a - b);
  const quarter = (k: number) => active[Math.floor((active.length - 1) * k)] ?? 0;
  const bounds = [quarter(0.25), quarter(0.5), quarter(0.75)];
  const species = new Uint8Array(days.length);
  const stage = new Uint8Array(days.length);
  for (let i = 0; i < days.length; i++) {
    const d = days[i]!;
    let best = 'other';
    let bestV = -1;
    for (const [k, v] of Object.entries(d.byKind)) {
      if (typeof v === 'number' && v > bestV) {
        best = k;
        bestV = v;
      }
    }
    species[i] = speciesOf(best);
    stage[i] = d.tokens > 0 ? 1 + bounds.filter((b) => d.tokens > b).length : 0;
  }
  return { days, grid, species, stage };
}

let scratch: HTMLCanvasElement | null = null;

function scratchFor(gw: number, gh: number): CanvasRenderingContext2D | null {
  if (!scratch) scratch = document.createElement('canvas');
  if (scratch.width !== gw) scratch.width = gw;
  if (scratch.height !== gh) scratch.height = gh;
  return scratch.getContext('2d');
}

function px(g: CanvasRenderingContext2D, x: number, y: number, c: string) {
  g.fillStyle = c;
  g.fillRect(x, y, 1, 1);
}

/** The palette of the scene for the colour scheme. */
function scenePalette(dark: boolean) {
  return dark
    ? { soil: '#3b2a18', soilTop: '#4a3420', wood: '#6e4a2a', woodDark: '#4a3019', stone: '#4b4a52', stoneDark: '#3a3940', lawn: '#1d3a2a', tuft: '#2b5540', tuftDark: '#132c20', fence: '#7d5a3a', fenceDark: '#5e4129', hillFar: '#1c2a52', hillNear: '#21504a', water: '#2d5fa0', waterLight: '#6fa8ef' }
    : { soil: '#7a5a38', soilTop: '#8a6a45', wood: '#b07a46', woodDark: '#8a5a30', stone: '#d6d2c6', stoneDark: '#b8b3a4', lawn: '#9ed87e', tuft: '#b6e898', tuftDark: '#6fbd5e', fence: '#a47a4c', fenceDark: '#c49a66', hillFar: '#8ac39a', hillNear: '#5fae62', water: '#3b7fd0', waterLight: '#a8d8ff' };
}

function drawSky(g: CanvasRenderingContext2D, gw: number, skyH: number, dark: boolean, t: number) {
  const bands = dark ? ['#070b20', '#0d1433', '#16204a', '#1f2b5c', '#2a3a6e'] : ['#7fbcf2', '#9bcdf6', '#b4dcfa', '#cbe8fb', '#e2f3fd'];
  for (let y = 0; y < skyH; y++) {
    g.fillStyle = bands[Math.min(bands.length - 1, Math.floor((y * bands.length) / Math.max(1, skyH)))]!;
    g.fillRect(0, y, gw, 1);
  }
  if (dark) {
    for (let i = 0; i < 36; i++) {
      const sx = Math.floor(noise(i * 3.1) * gw);
      const sy = Math.floor(noise(i * 7.7) * (skyH * 0.7));
      if (Math.sin(t * 1.6 + i) > -0.3) px(g, sx, sy, i % 5 === 0 ? '#fff6c8' : '#dfe6ff');
    }
    const mx = Math.floor(gw * 0.86);
    const my = Math.floor(skyH * 0.3);
    for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) if (x * x + y * y <= 36) px(g, mx + x, my + y, '#f2eedb');
    px(g, mx - 3, my - 2, '#d8d2b8');
    px(g, mx + 2, my + 3, '#d8d2b8');
  } else {
    const sx = Math.floor(gw * 0.86);
    const sy = Math.floor(skyH * 0.3);
    for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) if (x * x + y * y <= 36) px(g, sx + x, sy + y, '#ffd23f');
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2 + t * 0.1;
      px(g, Math.round(sx + Math.cos(ang) * 9), Math.round(sy + Math.sin(ang) * 9), '#ffe98a');
    }
    for (let c = 0; c < 3; c++) {
      const cx = Math.floor(((noise(c * 4.1) * gw + t * 1.2 * (c + 1)) % (gw + 30)) - 15);
      const cy = 4 + c * 6;
      for (let x = -6; x <= 6; x++) for (let y = 0; y <= 2; y++) if (y > 0 || Math.abs(x) <= 3) px(g, cx + x, cy + y, '#ffffff');
    }
  }
}

/** The lawn's texture is the same every frame for a size and scheme, so it is painted once and copied. */
const grassCache = new Map<string, HTMLCanvasElement>();

function grassPicture(gw: number, rows: number, dark: boolean): HTMLCanvasElement | null {
  const key = `${gw}x${rows}x${dark ? 'd' : 'l'}`;
  const known = grassCache.get(key);
  if (known) return known;
  if (grassCache.size > 12) grassCache.clear();
  const pic = document.createElement('canvas');
  pic.width = gw;
  pic.height = rows;
  const pg = pic.getContext('2d');
  if (!pg) return null;
  const c = scenePalette(dark);
  pg.fillStyle = c.lawn;
  pg.fillRect(0, 0, gw, rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < gw; x++) {
      const r = noise(x * 0.91 + y * 2.37);
      if (r > 0.82) px(pg, x, y, c.tuft);
      else if (r < 0.06) px(pg, x, y, c.tuftDark);
    }
  }
  grassCache.set(key, pic);
  return pic;
}

function drawGrass(g: CanvasRenderingContext2D, gw: number, y0: number, gh: number, dark: boolean) {
  const pic = grassPicture(gw, Math.max(1, gh - y0), dark);
  if (pic) g.drawImage(pic, 0, y0);
}

function drawStone(g: CanvasRenderingContext2D, gw: number, y0: number, dark: boolean, x0 = 0) {
  const c = scenePalette(dark);
  g.fillStyle = c.stone;
  g.fillRect(x0, y0, gw - x0, PATH - 1);
  for (let x = x0; x < gw; x++) {
    const r = noise(x * 1.7 + y0 * 0.31);
    if (r > 0.7) px(g, x, y0 + (r > 0.85 ? 1 : 0), c.stoneDark);
  }
}

function drawFence(g: CanvasRenderingContext2D, gw: number, fenceY: number, dark: boolean) {
  const c = scenePalette(dark);
  g.fillStyle = c.fence;
  for (let x = 0; x < gw; x += 6) g.fillRect(x, fenceY - 4, 1, 9);
  g.fillStyle = c.fenceDark;
  g.fillRect(0, fenceY - 2, gw, 1);
  g.fillRect(0, fenceY + 1, gw, 1);
}

function drawWateringCan(g: CanvasRenderingContext2D, x: number, y: number, dark: boolean) {
  g.fillStyle = dark ? '#3c7fd0' : '#2f6fb8';
  g.fillRect(x, y + 2, 6, 4);
  g.fillStyle = dark ? '#6fa8ef' : '#8fc0f0';
  g.fillRect(x + 1, y + 2, 4, 1);
  g.fillStyle = dark ? '#2a5fa8' : '#245a98';
  g.fillRect(x + 6, y + 1, 3, 1);
  g.fillRect(x + 8, y, 1, 2);
  g.fillRect(x - 2, y + 3, 1, 2);
  g.fillStyle = dark ? '#14261a' : '#14261a';
  g.fillRect(x + 1, y + 1, 4, 1);
}

function drawPond(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, t: number, dark: boolean) {
  const c = scenePalette(dark);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - w / 2) / (w / 2);
      const dy = (y - h / 2) / (h / 2);
      if (dx * dx + dy * dy > 1) continue;
      const ripple = noise(x * 0.8 + Math.floor(t * 2) + y * 0.4);
      px(g, x0 + x, y0 + y, ripple > 0.9 ? c.waterLight : c.water);
    }
  }
  g.fillStyle = dark ? '#14261a' : '#14261a';
  g.fillRect(x0 + 1, y0 + h - 1, w - 2, 1);
  // A lily pad, and a fish circling under the water.
  px(g, x0 + Math.floor(w * 0.7), y0 + 2, '#3fa34d');
  px(g, x0 + Math.floor(w * 0.7) + 1, y0 + 2, '#8fdc6a');
  const a = t * 0.9;
  const fx = Math.round(x0 + w / 2 + Math.cos(a) * (w * 0.28));
  const fy = Math.round(y0 + h / 2 + Math.sin(a) * (h * 0.22));
  px(g, fx, fy, '#ff9a3c');
  px(g, fx + 1, fy, '#ff9a3c');
  px(g, fx - 1, fy, '#c9551c');
}

function drawSign(g: CanvasRenderingContext2D, x: number, y: number, dark: boolean) {
  g.fillStyle = dark ? '#5e4129' : '#8a5a30';
  g.fillRect(x + 4, y + 6, 1, 8);
  g.fillStyle = dark ? '#7d5a3a' : '#c49a66';
  g.fillRect(x, y, 34, 7);
  g.fillStyle = dark ? '#4a3019' : '#8a5a30';
  g.fillRect(x, y + 6, 34, 1);
}

function drawPlant(g: CanvasRenderingContext2D, pixels: Pixel[], plotX: number, rowY: number, grow: number, sway: number) {
  const rowsShown = Math.ceil(SPR_H * grow);
  for (const q of pixels) {
    if (q.y < SPR_H - rowsShown) continue;
    const sx = plotX - Math.floor(SPR_W / 2) + q.x + (q.y < 8 ? sway : 0);
    const sy = rowY + q.y;
    px(g, sx, sy, q.c);
  }
}

function drawBed(g: CanvasRenderingContext2D, cellX: number, rowY: number, cw: number, dark: boolean, quiet: boolean) {
  const c = scenePalette(dark);
  if (quiet) {
    // A day with no use is bare soil, flat and faint, so it does not compete with the plants.
    g.fillStyle = mixHex(c.lawn, c.soil, 0.5);
    g.fillRect(cellX + 2, rowY + SPR_H, cw - 4, 3);
    return;
  }
  // Raised bed: soil inside a wooden edge.
  g.fillStyle = c.wood;
  g.fillRect(cellX + 1, rowY + SPR_H, cw - 2, 5);
  g.fillStyle = c.soil;
  g.fillRect(cellX + 2, rowY + SPR_H, cw - 4, 3);
  g.fillStyle = c.soilTop;
  g.fillRect(cellX + 2, rowY + SPR_H, cw - 4, 1);
  g.fillStyle = c.woodDark;
  g.fillRect(cellX + 1, rowY + SPR_H + 4, cw - 2, 1);
}

function drawFrame(prep: Prepared, days: UsageDay[], picked: number | null, f: Frame, footL: number) {
  const { p: prog, t, dark } = f;
  const { grid } = prep;
  const gw = Math.floor(f.w / grid.lp);
  const gh = Math.floor(f.h / grid.lp);
  const g = scratchFor(gw, gh);
  if (!g) return;
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, gw, gh);
  const c = scenePalette(dark);
  const bedBottom = gh - footL;
  const bedsH = grid.rows * ROW_STEP;
  // The beds fill the stage from the fence down; the fence sits above them.
  const fenceY = Math.max(SKY_MIN, bedBottom - bedsH - 14);
  drawSky(g, gw, fenceY + 3, dark, t);
  // Hills run down behind the fence, so no gap of sky or background shows between them.
  for (let x = 0; x < gw; x++) {
    const far = Math.round(14 + 5 * Math.sin(x * 0.05) + 3 * Math.sin(x * 0.13));
    g.fillStyle = c.hillFar;
    g.fillRect(x, fenceY - far, 1, far + 4);
    const near = Math.round(7 + 3 * Math.sin(x * 0.07 + 1));
    g.fillStyle = c.hillNear;
    g.fillRect(x, fenceY - near, 1, near + 4);
  }
  // Lawn under the fence, with a stone path along it for the gardener.
  drawGrass(g, gw, fenceY + 3, gh, dark);
  drawStone(g, gw, fenceY + 6, dark, grid.bedX - 4);
  drawFence(g, gw, fenceY, dark);
  // Decorations in the column beside the beds.
  if (grid.bedX > 8) {
    drawSign(g, 3, fenceY + 6, dark);
    drawWateringCan(g, 10, fenceY + 12 + Math.round(Math.sin(t * 0.7) * 1), dark);
    drawPond(g, 4, bedBottom - 16, 30, 12, t, dark);
  }
  // Bed rows, each with its plots.
  const cw = grid.cw;
  const span = Math.max(1, grid.cols * cw);
  const bedX = grid.bedX + Math.max(0, Math.floor((gw - grid.bedX - 4 - span) / 2));
  const bedTop = fenceY + 9;
  for (let i = 0; i < days.length; i++) {
    const r = Math.floor(i / grid.cols);
    const col = i % grid.cols;
    const cellX = bedX + col * cw;
    const rowY = bedTop + r * ROW_STEP;
    if (rowY + CELL_H > bedBottom) break;
    const day = days[i]!;
    drawBed(g, cellX, rowY, cw, dark, day.tokens <= 0);
    const plotX = cellX + Math.floor(cw / 2);
    if (picked === i) {
      g.fillStyle = dark ? '#7d95ff' : '#1f3fe0';
      g.fillRect(cellX, rowY - 1, cw, 1);
      g.fillRect(cellX, rowY + CELL_H - 1, cw, 1);
      g.fillRect(cellX, rowY - 1, 1, CELL_H + 1);
      g.fillRect(cellX + cw - 1, rowY - 1, 1, CELL_H + 1);
    }
    if (day.tokens <= 0) continue;
    const stage = prep.stage[i]!;
    const grow = prog >= 1 ? 1 : Math.max(0, Math.min(1, (prog * 1.3 - (i / Math.max(1, days.length)) * 0.3) / 0.7));
    if (grow <= 0) continue;
    const sway = Math.round(Math.sin(t * 1.4 + i * 0.6) * (stage >= 3 ? 1 : 0));
    drawPlant(g, STAGES[prep.species[i]!]![stage]!, plotX, rowY, grow, sway);
  }
  // Petals drift from the blooms; bees visit.
  for (let i = 0; i < days.length; i++) {
    if (prep.stage[i]! < 4) continue;
    const r = Math.floor(i / grid.cols);
    const col = i % grid.cols;
    const plotX = bedX + col * cw + Math.floor(cw / 2);
    const rowY = bedTop + r * ROW_STEP;
    for (let k = 0; k < 2; k++) {
      const fall = (t * 5 + noise(i * 3 + k) * 14) % 14;
      px(g, plotX + Math.round(Math.sin(fall * 0.5 + k) * 2), rowY + Math.floor(fall), k ? '#ffc0d8' : '#ff8fb8');
    }
  }
  // Gardener on the path, walking along it: plants come up as he passes.
  const span2 = Math.max(1, gw - 4);
  const gx = prog < 1 ? Math.floor(prog * span2) : Math.floor(span2 - Math.abs(((t * 9) % (2 * span2)) - span2));
  const gy = fenceY + 6 - 8;
  g.fillStyle = dark ? '#e6c9a0' : '#f0c79a';
  g.fillRect(gx + 1, gy + 1, 2, 2);
  g.fillStyle = dark ? '#3e6fb0' : '#2f5fa0';
  g.fillRect(gx, gy + 3, 4, 3);
  g.fillStyle = dark ? '#5c3a20' : '#7a4a22';
  g.fillRect(gx, gy, 4, 1);
  g.fillStyle = dark ? '#2a2a2a' : '#3a2a20';
  g.fillRect(gx, gy + 6, 1, 2);
  g.fillRect(gx + 3, gy + 6, 1, 2);
  // A bee over the beds.
  const bx = Math.floor(gw * 0.5 + Math.cos(t * 0.8) * gw * 0.42);
  const by = Math.floor(bedTop - 4 + Math.sin(t * 1.6) * 4);
  g.fillStyle = '#ffd23f';
  g.fillRect(bx, by, 3, 2);
  g.fillStyle = '#2a2a2a';
  g.fillRect(bx + 1, by, 1, 2);
  g.fillStyle = Math.floor(t * 12) % 2 ? '#ffffff' : '#d8e6ff';
  g.fillRect(bx + 1, by - 1, 1, 1);
}

/** The picker's preview: the last eight days, two rows of four, plants filling its height. */
function drawPreview(ctx: CanvasRenderingContext2D, days: UsageDay[], w: number, h: number, dark: boolean, t: number, species: Uint8Array, stage: Uint8Array) {
  const pick = days.slice(-PREVIEW_DAYS);
  const lp = Math.max(1, Math.min(Math.floor(h / (2 * CELL_H)), Math.floor(w / (4 * (SPR_W + 6)))));
  const gw = Math.floor(w / lp);
  const gh = Math.floor(h / lp);
  const g = scratchFor(gw, gh);
  if (!g) return;
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, gw, gh);
  drawGrass(g, gw, 0, gh, dark);
  const cols = 4;
  const cw = Math.floor(gw / cols);
  const rowH = Math.floor(gh / 2);
  for (let i = 0; i < pick.length; i++) {
    const r = Math.floor(i / cols);
    const col = i % cols;
    const cellX = col * cw;
    const rowY = r * rowH + 1;
    const idx = days.length - pick.length + i;
    drawBed(g, cellX, rowY, cw, dark, days[idx]!.tokens <= 0);
    const plotX = cellX + Math.floor(cw / 2);
    const day = days[idx]!;
    if (day.tokens <= 0) continue;
    const sway = Math.round(Math.sin(t * 1.4 + i) * (stage[idx]! >= 3 ? 1 : 0));
    drawPlant(g, STAGES[species[idx]!]![stage[idx]!]!, plotX, rowY - 1, 1, sway);
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch!, 0, 0, gw, gh, 0, 0, gw * lp, gh * lp);
}

function GardenStage({ report, dark, reduced, phone, picked: pickedInReport, onPick, replayToken, preview }: StageProps) {
  // The garden draws from its first day with use (see gardenFrom). Picks are numbered in the report, so the offset is kept at the edges.
  const from = preview ? 0 : gardenFrom(report.days);
  const days = useMemo(() => (from > 0 ? report.days.slice(from) : report.days), [report.days, from]);
  const picked = pickedInReport === null || pickedInReport < from ? null : pickedInReport - from;
  const cache = useRef<{ w: number; phone: boolean; days: UsageDay[]; prep: Prepared } | null>(null);
  const prepFor = (w: number): Prepared => {
    const c = cache.current;
    if (c && c.w === w && c.phone === phone && c.days === days) return c.prep;
    const prep = prepare(days, w, phone);
    cache.current = { w, phone, days, prep };
    return prep;
  };
  const heightFor = useCallback(
    (w: number) => {
      if (preview) return PREVIEW_H;
      const g = gardenGrid(days, w, phone);
      const natural = (SKY_MIN + 9 + g.rows * ROW_STEP + 14) * g.lp + FOOT_CSS;
      return Math.max(phone ? MIN_H_PHONE : MIN_H, natural);
    },
    [days, phone, preview],
  );
  const enterMs = phone ? 2400 : 3400;

  const drawStage = useCallback(
    (f: Frame) => {
      if (f.preview) {
        const prep = prepFor(f.w);
        drawPreview(f.ctx, days, f.w, f.h, f.dark, f.t, prep.species, prep.stage);
        return;
      }
      const prep = prepFor(f.w);
      const lp = prep.grid.lp;
      const footL = Math.ceil(FOOT_CSS / lp);
      drawFrame(prep, days, picked, f, footL);
      const gw = Math.floor(f.w / lp);
      const gh = Math.floor(f.h / lp);
      const ctx = f.ctx;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(scratch!, 0, 0, gw, gh, 0, 0, gw * lp, gh * lp);
      // The footer has a strip of its own under the beds.
      const ink = inkFor(f.dark);
      ctx.fillStyle = f.dark ? 'rgba(17,19,28,0.92)' : 'rgba(244,245,249,0.92)';
      ctx.fillRect(0, f.h - FOOT_CSS, f.w, FOOT_CSS);
      ctx.imageSmoothingEnabled = true;
      // Month names sit in the sky above the first bed of that month.
      const fenceY = fenceYOf(prep, f.h);
      const span = prep.grid.cols * prep.grid.cw;
      const bedX = prep.grid.bedX + Math.max(0, Math.floor((gw - prep.grid.bedX - 4 - span) / 2));
      ctx.font = `600 ${GARDEN_MONTH_PX}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = ink.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      let lastLabelX = -40;
      for (const mark of gardenMonthMarks(days)) {
        const col = mark.index % prep.grid.cols;
        const x = (bedX + col * prep.grid.cw) * lp;
        if (x < lastLabelX + GARDEN_MONTH_GAP) continue;
        ctx.fillText(mark.label, x, Math.max(GARDEN_MONTH_PX + 2, fenceY * lp - 4));
        lastLabelX = x;
      }
      if (picked !== null && days[picked]) {
        const r = Math.floor(picked / prep.grid.cols);
        const col = picked % prep.grid.cols;
        const span = prep.grid.cols * prep.grid.cw;
        const bedX = prep.grid.bedX + Math.max(0, Math.floor((gw - prep.grid.bedX - 4 - span) / 2));
        const x0 = (bedX + col * prep.grid.cw) * lp;
        const y0 = (fenceYOf(prep, f.h) + 9 + r * ROW_STEP) * lp;
        dayLabel(ctx, `${days[picked]!.day}: ${formatInt(days[picked]!.tokens)} tokens${estMark([days[picked]!])}`, x0 + (prep.grid.cw * lp) / 2, y0, f.w, ink);
      }
      const total = days.reduce((s, d) => s + d.tokens, 0);
      const active = days.filter((d) => d.tokens > 0).length;
      ctx.font = '600 13px Inter, system-ui, sans-serif';
      ctx.fillStyle = ink.text;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(`Grew ${formatShort(total)} tokens${estMark(days)}`, 14, f.h - 29);
      ctx.font = '13px Inter, system-ui, sans-serif';
      ctx.fillStyle = ink.muted;
      ctx.textAlign = 'right';
      ctx.fillText(`${active} of ${days.length} active ${days.length === 1 ? 'day' : 'days'}`, f.w - 14, f.h - 29);
      // The days the garden shows, in words, so a reader knows where it starts.
      if (days.length > 0) {
        ctx.textAlign = 'left';
        ctx.fillText(`Showing ${spanWords(days[0]?.day, days[days.length - 1]?.day)}`, 14, f.h - 11);
      }
      ctx.textAlign = 'left';
    },
    // prepFor reads the cache; the data and the picked day are what change the picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, picked, phone],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs, idle: true, reduced, replayToken, dark, phone, preview, draw: drawStage });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    if (preview) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { w, h } = size.current;
    const prep = prepFor(w);
    const lp = prep.grid.lp;
    const gx = x / lp;
    const gy = y / lp;
    const fenceY = fenceYOf(prep, h);
    const bedTop = fenceY + 9;
    const span = prep.grid.cols * prep.grid.cw;
    const gw = Math.floor(w / lp);
    const bedX = prep.grid.bedX + Math.max(0, Math.floor((gw - prep.grid.bedX - 4 - span) / 2));
    const c = Math.floor((gx - bedX) / prep.grid.cw);
    const r = Math.floor((gy - bedTop) / ROW_STEP);
    const i = r * prep.grid.cols + c;
    if (c >= 0 && c < prep.grid.cols && r >= 0 && i < days.length && gy - bedTop - r * ROW_STEP < CELL_H) onPick(i + from);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Pixel garden: a plant bed for each day, taller for more use. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    />
  );
}

/** The fence's logical row for a stage height, shared by the drawing and the pointer. */
function fenceYOf(prep: Prepared, h: number): number {
  const lp = prep.grid.lp;
  const gh = Math.floor(h / lp);
  const footL = Math.ceil(FOOT_CSS / lp);
  return Math.max(SKY_MIN, gh - footL - prep.grid.rows * ROW_STEP - 14);
}

export const pixelGarden: AnalyticsTheme = {
  id: 'garden',
  name: 'Pixel Garden',
  blurb: 'Plants grow with use, under a real sky',
  Stage: GardenStage,
  chart: { barRadius: 0, barEase: 'steps(8, end)', lineDash: [2, 3], lineGlow: false },
};
