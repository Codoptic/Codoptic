'use client';

import { useCallback, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, formatShort } from '../grid';
import { inkFor } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { dayLabel, noise } from './paint';
import { useStage, type Frame } from './useStage';

/**
 * Pixel Garden. The whole picture is drawn on a small grid of logical pixels and scaled up by a whole number of screen pixels, with
 * smoothing off, so every pixel is crisp at every size. A day is a plant bed: a plant for a busy day, grown to one of four stages by
 * its strength, and coloured by the kind it was used for most. Quiet days are bare soil or a sprout. A gardener walks the path and a
 * bee flies over the beds; the plants grow as the gardener passes, and afterwards petals drift and bees visit the flowers.
 */

/** Logical pixels: a sprite pixel is one logical pixel. The scene is designed for this width; the scale grows with the stage. */
const SCENE_W = 240;
const SKY_MIN = 34;
const FENCE_GAP = 8;
/** Space under the beds for the figures line, in CSS pixels (whatever the pixel size). */
const FOOT_CSS = 30;
const MIN_H = 260;

const COLOUR: Record<string, string> = {
  g: '#3c8a3c',
  l: '#7fd06a',
  d: '#2e6b2e',
  y: '#ffd23f',
  o: '#ff8c2e',
  r: '#e0443e',
  p: '#ff8fb8',
  v: '#a77bff',
  w: '#f4f4f4',
};

/** Flower pixels, which turn to leaves on the younger stages. */
const FLOWER = new Set(['y', 'o', 'r', 'p', 'v', 'w']);

/** One species per kind of use. Each sprite is 7 by 7; row 6 sits on the soil. */
interface Species {
  name: string;
  kinds: string[];
  rows: string[];
}

const SPECIES: Species[] = [
  {
    name: 'Sunflower',
    kinds: ['chat'],
    rows: ['..yyy..', '.yoooy.', '..yyy..', '...g...', '..lgl..', '...g...', '.lgdgl.'],
  },
  {
    name: 'Tomato',
    kinds: ['helper'],
    rows: ['..rr...', '.rrrr..', '..rr...', '...g.l.', '..lgd..', '...g...', '.lgdgl.'],
  },
  {
    name: 'Lettuce',
    kinds: ['check'],
    rows: ['..lll..', '.lwlwl.', 'lldlldl', 'lldlldl', '..ggg..', '...g...', '.lgdgl.'],
  },
  {
    name: 'Tulip',
    kinds: ['research'],
    rows: ['..p.p..', '.ppppp.', '..ppp..', '..g.g..', '..g.g..', '..lgl..', '.lgdgl.'],
  },
  {
    name: 'Bush',
    kinds: ['search', 'picture', 'voice', 'diagram', 'other'],
    rows: ['..vv...', '.vdvd..', '..vvd..', 'lgdgdgl', '.lgdgl.', '...g...', '.lgdgl.'],
  },
];

function speciesOf(kind: string): number {
  const i = SPECIES.findIndex((s) => s.kinds.includes(kind));
  return i < 0 ? SPECIES.length - 1 : i;
}

/** The pixels a plant shows at a growth stage (1 to 4): a sprout, a young plant, a grown plant, and a flowering plant. */
interface PlantPixel {
  x: number;
  y: number;
  c: string;
  flower: boolean;
}

const stagePixels: PlantPixel[][][] = SPECIES.map((s) =>
  [0, 1, 2, 3].map((stage) => {
    const first = [4, 2, 0, 0][stage]!;
    const out: PlantPixel[] = [];
    for (let row = first; row < 7; row++) {
      const line = s.rows[row] ?? '';
      for (let col = 0; col < 7; col++) {
        const ch = line[col];
        if (!ch || ch === '.') continue;
        const flower = FLOWER.has(ch);
        // Younger stages show leaves where the flowers will be.
        const shown = flower && stage < 3 ? 'l' : ch;
        out.push({ x: col, y: row, c: shown, flower });
      }
    }
    return out;
  }),
);

interface Prepared {
  days: UsageDay[];
  lp: number;
  gw: number;
  cols: number;
  rows: number;
  cw: number;
  ch: number;
  species: Uint8Array;
  stage: Uint8Array;
}

/** The plant bed grid for a stage width: how many plots across, and the logical pixel size that keeps the scene crisp. */
export function gardenGrid(days: UsageDay[], w: number) {
  const count = Math.max(1, days.length);
  // Plots across: fewer for a short range, so the beds stay big.
  const target = count <= 7 ? count : count <= 30 ? 10 : count <= 90 ? 20 : 40;
  const plot = (gw: number, cols: number) => {
    const cw = Math.max(9, Math.min(40, Math.floor((gw - 12) / cols)));
    const ch = Math.max(10, Math.round(cw * 1.1));
    return { cols, rows: Math.ceil(count / cols), cw, ch };
  };
  // The biggest pixel size whose widest layout fits 520 px tall; a long range at the largest size goes to the smallest one that fits.
  for (let lp = Math.max(1, Math.floor(w / SCENE_W)); lp >= 1; lp--) {
    const gw = Math.max(40, Math.floor(w / lp));
    const colsMax = Math.max(1, Math.floor((gw - 12) / 9));
    const first = Math.max(1, Math.min(count, target, colsMax));
    for (let cols = first; cols >= 1; cols--) {
      const candidate = plot(gw, cols);
      if ((SKY_MIN + FENCE_GAP + 12 + candidate.rows * candidate.ch) * lp + FOOT_CSS <= 520) return { lp, gw, ...candidate };
    }
  }
  // Nothing fits at any size: the one-pixel scene with the widest layout (the picture is taller than the cap and scrolls).
  const gw = Math.max(40, w);
  const first = Math.max(1, Math.min(count, target, Math.floor((gw - 12) / 9)));
  return { lp: 1, gw, ...plot(gw, first) };
}

function prepare(days: UsageDay[], w: number): Prepared {
  const g = gardenGrid(days, w);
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
  return { days, ...g, species, stage };
}

/** Logical canvas, reused between frames. */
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

function drawScene(g: CanvasRenderingContext2D, p: Prepared, gw: number, gh: number, days: UsageDay[], dark: boolean, t: number, prog: number, picked: number | null, footL: number) {
  const bedBottom = gh - footL;
  const bedTop = bedBottom - p.rows * p.ch;
  const skyH = Math.max(SKY_MIN, bedTop - FENCE_GAP - 12);
  // Sky, banded so it reads as a gradient in pixels.
  const bands = dark ? ['#070b20', '#0d1433', '#16204a', '#1f2b5c', '#2a3a6e'] : ['#7fbcf2', '#9bcdf6', '#b4dcfa', '#cbe8fb', '#e2f3fd'];
  for (let y = 0; y < skyH; y++) {
    g.fillStyle = bands[Math.min(bands.length - 1, Math.floor((y * bands.length) / skyH))]!;
    g.fillRect(0, y, gw, 1);
  }
  if (dark) {
    for (let i = 0; i < 36; i++) {
      const sx = Math.floor(noise(i * 3.1) * gw);
      const sy = Math.floor(noise(i * 7.7) * (skyH * 0.7));
      const on = Math.sin(t * 1.6 + i) > -0.3;
      if (on) px(g, sx, sy, i % 5 === 0 ? '#fff6c8' : '#dfe6ff');
    }
    // Moon: a disc of pixels with a crater or two.
    const mx = Math.floor(gw * 0.86);
    const my = 13;
    for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++) if (x * x + y * y <= 49) px(g, mx + x, my + y, '#f2eedb');
    px(g, mx - 3, my - 2, '#d8d2b8');
    px(g, mx + 2, my + 3, '#d8d2b8');
    px(g, mx + 1, my - 4, '#d8d2b8');
  } else {
    const sx = Math.floor(gw * 0.86);
    const sy = 13;
    for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++) if (x * x + y * y <= 49) px(g, sx + x, sy + y, '#ffd23f');
    // Sun rays, drawn as pixels a little out from the disc.
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2 + t * 0.1;
      px(g, Math.round(sx + Math.cos(ang) * 10), Math.round(sy + Math.sin(ang) * 10), '#ffe98a');
    }
    // Clouds: flat pixel puffs that drift slowly.
    for (let c = 0; c < 3; c++) {
      const cx = Math.floor(((noise(c * 4.1) * gw + t * 1.2 * (c + 1)) % (gw + 30)) - 15);
      const cy = 8 + c * 9;
      for (let x = -6; x <= 6; x++) for (let y = 0; y <= 2; y++) if (y === 0 ? Math.abs(x) <= 3 : true) px(g, cx + x, cy + y, '#ffffff');
    }
  }
  // Hills: a far range and a near one, each a column of pixels.
  for (let x = 0; x < gw; x++) {
    const far = Math.round(16 + 6 * Math.sin(x * 0.05) + 3 * Math.sin(x * 0.13));
    g.fillStyle = dark ? '#1c2a52' : '#8ac39a';
    g.fillRect(x, skyH - far, 1, far + 1);
    const near = Math.round(8 + 4 * Math.sin(x * 0.07 + 1));
    g.fillStyle = dark ? '#21504a' : '#5fae62';
    g.fillRect(x, skyH - near, 1, near + 1);
  }
  // Fence along the back of the beds: posts and two rails.
  const fenceY = bedTop - FENCE_GAP;
  const post = dark ? '#7d5a3a' : '#a47a4c';
  g.fillStyle = post;
  for (let x = 0; x < gw; x += 6) g.fillRect(x, fenceY - 4, 1, 8);
  g.fillStyle = dark ? '#5e4129' : '#c49a66';
  g.fillRect(0, fenceY - 2, gw, 1);
  g.fillRect(0, fenceY + 1, gw, 1);
  // Path in front of the fence, and the lawn the beds stand on.
  g.fillStyle = dark ? '#3a3328' : '#e2d2b0';
  g.fillRect(0, fenceY + 2, gw, FENCE_GAP - 2);
  g.fillStyle = dark ? '#1f3a2c' : '#cfeab4';
  g.fillRect(0, fenceY + FENCE_GAP, gw, gh - fenceY - FENCE_GAP);
  // The gardener: walks the path back and forth, and sweeps along it as the plants come up.
  const span = Math.max(1, gw - 4);
  const gx = prog < 1 ? Math.floor(prog * span) : Math.floor(span - Math.abs(((t * 9) % (2 * span)) - span));
  const gy = fenceY + 2 - 7;
  g.fillStyle = dark ? '#e6c9a0' : '#f0c79a';
  g.fillRect(gx + 1, gy, 2, 2);
  g.fillStyle = dark ? '#3e6fb0' : '#2f5fa0';
  g.fillRect(gx, gy + 2, 4, 3);
  g.fillStyle = dark ? '#5c3a20' : '#7a4a22';
  g.fillRect(gx + 1, gy - 1, 2, 1);
  g.fillStyle = dark ? '#2a2a2a' : '#3a2a20';
  g.fillRect(gx, gy + 5, 1, 2);
  g.fillRect(gx + 3, gy + 5, 1, 2);
  // Beds: soil rows and plants, back to front.
  const soil = dark ? '#4a3420' : '#8a6a45';
  const soilDark = dark ? '#33230f' : '#6e5230';
  for (let i = 0; i < p.days.length; i++) {
    const r = Math.floor(i / p.cols);
    const c = i % p.cols;
    const x0 = 6 + c * p.cw + Math.floor((gw - 12 - p.cols * p.cw) / 2);
    const y0 = bedTop + r * p.ch;
    const baseY = y0 + p.ch - 2;
    const day = days[i]!;
    const plotX = x0 + Math.floor(p.cw / 2);
    // Soil: a plot with a darker lip.
    g.fillStyle = soil;
    g.fillRect(x0, baseY - 1, p.cw, 3);
    g.fillStyle = soilDark;
    g.fillRect(x0, baseY + 2, p.cw, 1);
    if (picked === i) {
      g.fillStyle = dark ? '#7d95ff' : '#1f3fe0';
      g.fillRect(x0 - 1, y0 - 1, p.cw + 2, 1);
      g.fillRect(x0 - 1, baseY + 3, p.cw + 2, 1);
      g.fillRect(x0 - 1, y0 - 1, 1, p.ch + 2);
      g.fillRect(x0 + p.cw, y0 - 1, 1, p.ch + 2);
    }
    if (day.tokens <= 0) {
      // Quiet days: bare soil, and a sprout on some of them.
      if (noise(i + 0.5) > 0.6) px(g, plotX, baseY - 1, '#7fd06a');
      continue;
    }
    const stage = p.stage[i]!;
    // Growth: a plant comes up from the first pass of the gardener, one plot after another.
    const grow = prog >= 1 ? 1 : Math.max(0, Math.min(1, (prog * 1.3 - (i / Math.max(1, days.length)) * 0.3) / 0.7));
    if (grow <= 0) continue;
    const sway = Math.round(Math.sin(t * 1.4 + i * 0.6) * (stage >= 2 ? 1 : 0));
    const pixels = stagePixels[p.species[i]!]![stage - 1]!;
    const rowsShown = Math.ceil(7 * grow);
    for (const q of pixels) {
      if (q.y < 7 - rowsShown) continue;
      const sx = plotX - 3 + q.x + (q.y < 4 ? sway : 0);
      const sy = baseY - (6 - q.y);
      const c2 = q.c === 'w' && dark ? '#ffffff' : COLOUR[q.c] ?? '#ffffff';
      px(g, sx, sy, c2);
    }
  }
  // Petals drift from the flowers on the busiest stages, and bees visit them.
  for (let i = 0; i < p.days.length; i++) {
    if (p.stage[i]! < 4) continue;
    const r = Math.floor(i / p.cols);
    const c = i % p.cols;
    const x0 = 6 + c * p.cw + Math.floor((gw - 12 - p.cols * p.cw) / 2);
    const y0 = bedTop + r * p.ch;
    for (let k = 0; k < 2; k++) {
      const fall = (t * 6 + noise(i * 3 + k) * 20) % 20;
      const pxX = x0 + Math.floor(p.cw / 2) + Math.round(Math.sin(fall * 0.5 + k) * 2);
      px(g, pxX, y0 + Math.floor(fall * 0.8), k ? '#ffc0d8' : '#ff8fb8');
    }
  }
  // Bee: a figure of eight over the beds.
  const bx = Math.floor(gw * 0.5 + Math.cos(t * 0.8) * gw * 0.42);
  const by = Math.floor(bedTop - 6 + Math.sin(t * 1.6) * 5);
  g.fillStyle = '#ffd23f';
  g.fillRect(bx, by, 3, 2);
  g.fillStyle = '#2a2a2a';
  g.fillRect(bx + 1, by, 1, 2);
  g.fillStyle = Math.floor(t * 12) % 2 ? '#ffffff' : '#d8e6ff';
  g.fillRect(bx + 1, by - 1, 1, 1);
}

function GardenStage({ report, dark, reduced, phone, picked, onPick, replayToken, preview }: StageProps) {
  const days = report.days;
  const cache = useRef<{ w: number; days: UsageDay[]; prep: Prepared } | null>(null);
  const prepFor = (w: number): Prepared => {
    const c = cache.current;
    if (c && c.w === w && c.days === days) return c.prep;
    const prep = prepare(days, w);
    cache.current = { w, days, prep };
    return prep;
  };
  const heightFor = useCallback(
    (w: number) => {
      const g = gardenGrid(days, w);
      return Math.max(MIN_H, (SKY_MIN + FENCE_GAP + 12 + g.rows * g.ch) * g.lp + FOOT_CSS);
    },
    [days],
  );
  const enterMs = phone ? 2400 : 3400;

  const drawStage = useCallback(
    (f: Frame) => {
      const prep = prepFor(f.w);
      const { lp } = prep;
      const gw = Math.floor(f.w / lp);
      const gh = Math.floor(f.h / lp);
      const g = scratchFor(gw, gh);
      if (!g) return;
      g.imageSmoothingEnabled = false;
      g.clearRect(0, 0, gw, gh);
      const footL = Math.ceil(FOOT_CSS / lp);
      drawScene(g, prep, gw, gh, days, f.dark, f.t, f.p, picked, footL);
      const ctx = f.ctx;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(scratch!, 0, 0, gw, gh, 0, 0, gw * lp, gh * lp);
      if (f.preview) return;
      const ink = inkFor(f.dark);
      // Labels are text, drawn at normal smoothing over the crisp scene.
      ctx.imageSmoothingEnabled = true;
      if (picked !== null && days[picked]) {
        const i = picked;
        const r = Math.floor(i / prep.cols);
        const c = i % prep.cols;
        const x0 = (6 + c * prep.cw + Math.floor((gw - 12 - prep.cols * prep.cw) / 2)) * lp;
        const y0 = (gh - footL - prep.rows * prep.ch + r * prep.ch) * lp;
        dayLabel(ctx, `${days[i]!.day}: ${formatInt(days[i]!.tokens)} tokens`, x0 + (prep.cw * lp) / 2, y0, f.w, ink);
      }
      const total = days.reduce((s, d) => s + d.tokens, 0);
      const active = days.filter((d) => d.tokens > 0).length;
      ctx.font = '600 13px Inter, system-ui, sans-serif';
      ctx.fillStyle = ink.text;
      ctx.textBaseline = 'middle';
      ctx.fillText(`Grew ${formatShort(total)} tokens`, 14, f.h - 15);
      ctx.font = '13px Inter, system-ui, sans-serif';
      ctx.fillStyle = ink.muted;
      ctx.textAlign = 'right';
      ctx.fillText(`${active} of ${days.length} active ${days.length === 1 ? 'day' : 'days'}`, f.w - 14, f.h - 15);
      ctx.textAlign = 'left';
    },
    // prepFor reads the cache; the data and the picked day are what change the picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, picked],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs, idle: true, reduced, replayToken, dark, phone, preview, draw: drawStage });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const prep = prepFor(size.current.w);
    const gh = Math.floor(size.current.h / prep.lp);
    const gx = x / prep.lp;
    const gy = y / prep.lp;
    const bedBottom = gh - Math.ceil(FOOT_CSS / prep.lp);
    const bedTop = bedBottom - prep.rows * prep.ch;
    const c = Math.floor((gx - 6 - Math.floor((prep.gw - 12 - prep.cols * prep.cw) / 2)) / prep.cw);
    const r = Math.floor((gy - bedTop) / prep.ch);
    const i = r * prep.cols + c;
    if (c >= 0 && c < prep.cols && r >= 0 && i < days.length) onPick(i);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Pixel garden: a plant for each day, taller for more use and coloured by the kind used most. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    />
  );
}

export const pixelGarden: AnalyticsTheme = {
  id: 'garden',
  name: 'Pixel Garden',
  blurb: 'Plants grow with use, under a real sky',
  Stage: GardenStage,
  chart: { barRadius: 0, barEase: 'steps(8, end)', lineDash: [2, 3], lineGlow: false },
};
