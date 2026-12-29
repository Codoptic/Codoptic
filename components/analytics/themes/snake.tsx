'use client';

import { useCallback, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, formatShort } from '../grid';
import { estMark } from '../figures';
import { inkFor, kindHue, mixHex } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { ball, dayLabel, easeOut, glow, noise, shade, shadow, tile } from './paint';
import { useStage, type Frame } from './useStage';
import { cellCentre, layoutBoard, pathCell, type BoardLayout } from './layout';

/**
 * Snake Crawl. The snake walks a serpentine path over the board (every cell once, neighbours only), eats each active day's fruit and
 * leaves a glossy body piece there. The board comes from layout.ts, so it fills the stage at every range and width.
 */

const PATROL_CELLS_PER_SEC = 1.6;
const MAX_BODY = 16;

/** Length of the intro, in ms: about 32 ms a cell, so a year takes 6 s and a week about 2 s. Used by the stage's clock too. */
export function introMs(days: number): number {
  return Math.round(Math.min(6000, Math.max(2200, days * 32)));
}

/** Everything the frame needs per path step, built once per data and width. */
interface Prepared {
  layout: BoardLayout;
  /** Path length: one step per cell of the board. */
  n: number;
  /** Day index (into report.days) at each path step, or -1. */
  dayAt: Int32Array;
  /** Tokens eaten after each step (running total over the path). */
  tokensThrough: Float64Array;
  /** Active days eaten after each step (running count). */
  daysThrough: Int32Array;
  /** Intro length in seconds. */
  introSec: number;
  /** How much each day was used, 0.3 to 1 for a day with use (the square root of its share of the busiest day); 0 when unused. */
  fill: Float32Array;
}

function prepare(days: UsageDay[], w: number, phone: boolean): Prepared {
  const layout = layoutBoard(days, w, phone);
  const board = layout.board;
  const n = board.cols * board.rows;
  const dayAt = new Int32Array(n).fill(-1);
  const tokensThrough = new Float64Array(n);
  const daysThrough = new Int32Array(n);
  // The square root of each day's share of the busiest: a very busy day does not flatten the rest into one colour, and a small day still shows.
  const fill = new Float32Array(days.length);
  const busiest = days.reduce((m, d) => Math.max(m, d.tokens), 0);
  for (let i = 0; i < days.length; i++) fill[i] = days[i]!.tokens > 0 && busiest > 0 ? 0.3 + 0.7 * Math.sqrt(days[i]!.tokens / busiest) : 0;
  let tokens = 0;
  let count = 0;
  for (let s = 0; s < n; s++) {
    const cell = pathCell(board, s);
    const day = board.dayAt[cell] ?? -1;
    dayAt[s] = day;
    if (day >= 0 && days[day]!.tokens > 0) {
      tokens += days[day]!.tokens;
      count += 1;
    }
    tokensThrough[s] = tokens;
    daysThrough[s] = count;
  }
  return { layout, n, dayAt, tokensThrough, daysThrough, introSec: introMs(days.length) / 1000, fill };
}

/** Where the head is on the path, and which way it faces. Intro: forward once, then it patrols back and forth. */
function headAt(prep: Prepared, p: number, t: number): { s: number; dir: number; reach: number } {
  const span = prep.n - 1;
  if (p < 1 || span <= 0) return { s: p * span, dir: 1, reach: p * span };
  const period = 2 * span;
  const x = span + Math.max(0, t - prep.introSec) * PATROL_CELLS_PER_SEC;
  const m = x % period;
  return m <= span ? { s: m, dir: 1, reach: span } : { s: period - m, dir: -1, reach: span };
}

interface Point {
  x: number;
  y: number;
}

/** The point on the path at a fractional step, interpolated between the two neighbouring cells (never across a gap). */
function pointAtStep(l: BoardLayout, n: number, s: number): Point {
  const span = n - 1;
  const c = Math.max(0, Math.min(span, s));
  const i = Math.floor(c);
  const f = c - i;
  const a = cellAtStep(l, i);
  if (f === 0 || i >= span) return a;
  const b = cellAtStep(l, i + 1);
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

function cellAtStep(l: BoardLayout, step: number): Point {
  const cell = pathCell(l.board, step);
  return cellCentre(l, cell % l.board.cols, Math.floor(cell / l.board.cols));
}

/** The snake's line: through the cell centres, with every bend rounded, sampled closely enough to paint as one body. */
function bodyLine(l: BoardLayout, n: number, s: number, dir: number, length: number, step: number): Point[] {
  const out: Point[] = [];
  const span = n - 1;
  for (let back = 0; back <= length; back += step) {
    const at = s - dir * back;
    if (at < 0 || at > span) break;
    // Averaged over half a cell each way, a corner becomes an arc and a straight stays straight.
    let x = 0;
    let y = 0;
    for (const off of [-0.42, -0.21, 0, 0.21, 0.42]) {
      const q = pointAtStep(l, n, at + off);
      x += q.x / 5;
      y += q.y / 5;
    }
    out.push({ x, y });
  }
  return out;
}

function draw(prep: Prepared, days: UsageDay[], picked: number | null, f: Frame) {
  const { ctx, w, h, p, t, dark, preview } = f;
  const ink = inkFor(dark);
  const l = prep.layout;
  const board = l.board;
  const cell = l.pitchX;
  const size = cell * l.fill;
  const skin = dark ? '#4fe3ca' : '#17b39c';
  const band = dark ? '#2aa897' : '#0d8172';
  const { s, dir, reach } = headAt(prep, p, t);

  // The ground: the board's own squares go on to the edges, fainter, so the stage has no empty border.
  const ground = ctx.createLinearGradient(0, 0, 0, h);
  ground.addColorStop(0, dark ? '#161a2b' : '#f5f7fd');
  ground.addColorStop(1, dark ? '#0d101b' : '#e6eaf6');
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, w, h);
  if (!preview) {
    ctx.fillStyle = dark ? 'rgba(125,149,255,0.045)' : 'rgba(31,63,224,0.035)';
    for (let x = l.x0 - Math.ceil(l.x0 / cell) * cell; x < w + cell; x += cell) {
      for (let y = l.y0 - Math.ceil(l.y0 / cell) * cell; y < h + cell && board.kind === 'rows'; y += cell) {
        ctx.beginPath();
        ctx.roundRect(x - size / 2, y - size / 2, size, size, size * 0.24);
        ctx.fill();
      }
    }
  }
  // The light the snake carries with it.
  const lit = pointAtStep(l, prep.n, s);
  if (!preview) glow(ctx, lit.x, lit.y, Math.max(cell * 4.5, 120), skin, dark ? 0.3 : 0.2);

  if (!preview) {
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    for (const lab of l.labels) ctx.fillText(lab.text, lab.x, lab.y);
  }

  const eatenUpTo = Math.floor(reach + 1e-6);
  for (let st = 0; st < prep.n; st++) {
    const day = prep.dayAt[st]!;
    if (day < 0) continue;
    const c = cellAtStep(l, st);
    const d = days[day]!;
    const active = d.tokens > 0;
    const k = prep.fill[day]!;
    const colour = kindHue(dominantKind(d) ?? 'chat', dark);
    // A sunken square: dark along its upper edge, light along the lower one. A day with use is filled with its colour, deeper for more use.
    const base = dark ? '#1c2136' : '#dfe4f1';
    ctx.fillStyle = active ? mixHex(base, colour, 0.25 + 0.6 * k) : base;
    ctx.beginPath();
    ctx.roundRect(c.x - size / 2, c.y - size / 2, size, size, size * 0.24);
    ctx.fill();
    if (cell > 14) {
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (!active) continue;
    if (st <= eatenUpTo) {
      // What it leaves behind: a tile that drops into the square, larger and stronger for a busier day.
      const landed = p < 1 ? easeOut((reach - st) / 2.2) : 1;
      if (dark && k >= 0.7) glow(ctx, c.x, c.y, size * 0.95, colour, 0.34 * landed);
      tile(ctx, c.x, c.y, size * (0.6 + 0.2 * k) * (1.25 - 0.25 * landed), colour, (0.6 + 0.4 * k) * landed);
      continue;
    }
    const bob = Math.sin(t * 2.4 + st * 0.8) * size * 0.04;
    // The fruit is the strong mark on an active square: large enough to read at the year's scale, and deeper for more use.
    const r = size * (0.24 + 0.12 * k);
    shadow(ctx, c.x + r * 0.15, c.y + size * 0.3, r * 1.1, dark ? 0.5 : 0.22, r * 0.45);
    glow(ctx, c.x, c.y + bob, r * 2.5, colour, dark ? 0.6 : 0.3);
    ball(ctx, c.x, c.y + bob, r, colour);
    if (size > 18) {
      // A stalk and a leaf make it a fruit.
      ctx.strokeStyle = shade(colour, -0.55);
      ctx.lineWidth = Math.max(1.2, r * 0.13);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(c.x, c.y + bob - r * 0.82);
      ctx.quadraticCurveTo(c.x + r * 0.05, c.y + bob - r * 1.2, c.x + r * 0.26, c.y + bob - r * 1.34);
      ctx.stroke();
      ctx.fillStyle = dark ? '#8fd16a' : '#4f9a2a';
      ctx.beginPath();
      ctx.ellipse(c.x + r * 0.42, c.y + bob - r * 1.02, r * 0.34, r * 0.16, -0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Sparks from the fruit just eaten.
  if (p < 1) {
    for (let st = Math.max(0, eatenUpTo - 3); st <= eatenUpTo && st < prep.n; st++) {
      const day = prep.dayAt[st]!;
      const k = (reach - st) / 2.6;
      if (day < 0 || days[day]!.tokens <= 0 || k >= 1) continue;
      const c = cellAtStep(l, st);
      const colour = kindHue(dominantKind(days[day]!) ?? 'chat', dark);
      ctx.strokeStyle = shade(colour, 0.2, 0.7 * (1 - k));
      ctx.lineWidth = Math.max(1, size * 0.07 * (1 - k));
      ctx.beginPath();
      ctx.arc(c.x, c.y, size * (0.4 + easeOut(k) * 0.75), 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 + noise(st + i) * 0.5;
        const far = size * (0.3 + easeOut(k) * (0.7 + noise(st * 3 + i) * 0.7));
        ball(ctx, c.x + Math.cos(a) * far, c.y + Math.sin(a) * far + k * k * size * 0.4, size * 0.08 * (1 - k) + 0.6, colour, 1 - k);
      }
    }
  }

  // The snake: one tube of overlapping lit balls from tail to head, banded, with a wave that runs down it as it moves.
  const eaten = prep.daysThrough[Math.max(0, Math.min(prep.n - 1, Math.floor(reach)))]!;
  const length = Math.min(MAX_BODY, 4 + eaten * 0.45, Math.max(3.5, prep.n * 0.42));
  const wide = size * 0.42;
  const step = Math.max(0.02, (wide * 0.1) / cell);
  const line = bodyLine(l, prep.n, s, dir, length, step);
  const count = Math.max(0, line.length - 1);
  const placed = line.map((q, j) => {
    const a = line[Math.max(0, j - 1)]!;
    const b = line[Math.min(count, j + 1)]!;
    const long = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const back = j * step;
    const sway = Math.sin(back * 2.1 - t * 5) * size * 0.075 * Math.min(1, back);
    const rest = j / Math.max(1, count);
    // Slim behind the head, full in the middle, a point at the tail; a meal bulges as it goes down.
    let r = wide * (rest < 0.12 ? 0.82 + rest * 1.5 : 1) * Math.min(1, Math.sqrt((1 - rest) * 1.9) + 0.08);
    const under = Math.round(s - dir * back);
    const meal = under >= 0 && under < prep.n && back > 0.6 && back < 7 && p < 1 && prep.dayAt[under]! >= 0 && days[prep.dayAt[under]!]!.tokens > 0;
    if (meal) r *= 1 + 0.22 * Math.max(0, Math.cos((s - dir * back - under) * Math.PI)) * (1 - back / 7);
    return { x: q.x + (-(a.y - b.y) / long) * sway, y: q.y + ((a.x - b.x) / long) * sway, r, back };
  });
  for (let j = count; j >= 0; j -= 6) {
    const q = placed[j];
    if (q) shadow(ctx, q.x + q.r * 0.25, q.y + q.r * 0.55, q.r * 1.5, dark ? 0.32 : 0.12);
  }
  for (let j = count; j >= 0; j--) {
    const q = placed[j];
    if (q) ball(ctx, q.x, q.y, q.r, Math.floor(q.back * 2.2) % 3 === 1 ? band : skin);
  }

  const nose = placed[0];
  if (nose) {
    const neck = placed[Math.min(count, Math.ceil(0.35 / step))] ?? nose;
    const angle = Math.atan2(nose.y - neck.y, nose.x - neck.x);
    const r = size * 0.45;
    ctx.save();
    ctx.translate(nose.x, nose.y);
    ctx.rotate(angle);
    const out = Math.max(0, Math.sin(t * 4.2)) ** 6;
    if (out > 0.02) {
      ctx.strokeStyle = dark ? '#ff7fb0' : '#d13a80';
      ctx.lineWidth = Math.max(1.2, r * 0.12);
      ctx.lineCap = 'round';
      const tip = r * (1.05 + 0.75 * out);
      ctx.beginPath();
      ctx.moveTo(r * 0.8, 0);
      ctx.lineTo(tip, 0);
      ctx.lineTo(tip + r * 0.24 * out, -r * 0.2);
      ctx.moveTo(tip, 0);
      ctx.lineTo(tip + r * 0.24 * out, r * 0.2);
      ctx.stroke();
    }
    ctx.rotate(-angle);
    // Two balls make a head with a muzzle; turning the light back keeps it at the top left.
    ball(ctx, 0, 0, r, skin);
    ball(ctx, Math.cos(angle) * r * 0.42, Math.sin(angle) * r * 0.42, r * 0.78, skin);
    const blink = Math.sin(t * 0.9) > 0.985 ? 0.15 : 1;
    for (const side of [-1, 1]) {
      const ex = Math.cos(angle) * r * 0.2 - Math.sin(angle) * side * r * 0.52;
      const ey = Math.sin(angle) * r * 0.2 + Math.cos(angle) * side * r * 0.52;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(ex, ey, r * 0.29, r * 0.29 * blink, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#10131f';
      ctx.beginPath();
      ctx.ellipse(ex + Math.cos(angle) * r * 0.09, ey + Math.sin(angle) * r * 0.09, r * 0.16, r * 0.17 * blink, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex + Math.cos(angle) * r * 0.09 - r * 0.05, ey + Math.sin(angle) * r * 0.09 - r * 0.06, r * 0.05 * blink, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (picked !== null && days[picked]) {
    const st = findStep(prep, picked);
    if (st >= 0) {
      const c = cellAtStep(l, st);
      ctx.strokeStyle = ink.text;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(c.x - size / 2 - 3, c.y - size / 2 - 3, size + 6, size + 6, size * 0.28);
      ctx.stroke();
      if (!preview) dayLabel(ctx, `${days[picked]!.day}: ${formatInt(days[picked]!.tokens)} tokens${estMark([days[picked]!])}`, c.x, c.y - size / 2, w, ink);
    }
  }

  if (!preview) {
    const at = Math.max(0, Math.min(prep.n - 1, Math.floor(reach)));
    const totalDays = prep.daysThrough[prep.n - 1] ?? 0;
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    ctx.fillText(`Eaten ${formatShort(prep.tokensThrough[at] ?? 0)} tokens${estMark(days)}`, 14, h - 15);
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.muted;
    ctx.textAlign = 'right';
    ctx.fillText(`${prep.daysThrough[at] ?? 0} of ${totalDays} active ${totalDays === 1 ? 'day' : 'days'}`, w - 14, h - 15);
    ctx.textAlign = 'left';
  }
}

function dominantKind(day: UsageDay): string | undefined {
  let best: string | undefined;
  let bestV = 0;
  for (const [k, v] of Object.entries(day.byKind)) {
    if (typeof v === 'number' && v > bestV) {
      best = k;
      bestV = v;
    }
  }
  return best;
}

/** Path step of a day, found by its index in `report.days`. */
function findStep(prep: Prepared, day: number): number {
  for (let s = 0; s < prep.n; s++) if (prep.dayAt[s] === day) return s;
  return -1;
}

function SnakeStage({ report, dark, reduced, phone, picked, onPick, replayToken, preview }: StageProps) {
  const days = report.days;
  // The board is laid out for the stage width; cache the last result so a frame does not rebuild it.
  const cache = useRef<{ w: number; phone: boolean; days: UsageDay[]; prep: Prepared } | null>(null);
  const prepFor = (w: number): Prepared => {
    const c = cache.current;
    if (c && c.w === w && c.phone === phone && c.days === days) return c.prep;
    const prep = prepare(days, w, phone);
    cache.current = { w, phone, days, prep };
    return prep;
  };
  const heightFor = useCallback((w: number) => layoutBoard(days, w, phone).height, [days, phone]);
  const enterMs = introMs(days.length);

  const drawFrame = useCallback(
    (f: Frame) => {
      const prep = prepFor(f.w);
      draw(prep, days, picked, f);
    },
    // prepFor closes over the cache; the data, the picked day and the phone layout are what change the picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, picked, phone, dark],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs, idle: true, reduced, replayToken, dark, phone, preview, draw: drawFrame });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { w } = size.current;
    const prep = prepFor(w);
    const l = prep.layout;
    let best = -1;
    let bestD = Infinity;
    for (let st = 0; st < prep.n; st++) {
      const day = prep.dayAt[st]!;
      if (day < 0) continue;
      const c = cellAtStep(l, st);
      const d = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = day;
      }
    }
    const reach = l.pitchX * 0.7;
    if (best >= 0 && bestD <= reach * reach) onPick(best);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Snake Crawl: a snake eats each active day, one piece of body for each. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    />
  );
}

export const snakeCrawl: AnalyticsTheme = {
  id: 'snake',
  name: 'Snake Crawl',
  blurb: 'A snake eats its way through the active days',
  Stage: SnakeStage,
  chart: { barRadius: 2, barEase: 'steps(6, end)', lineDash: [], lineGlow: false },
};
