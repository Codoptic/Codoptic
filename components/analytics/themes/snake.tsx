'use client';

import { useCallback, useRef } from 'react';
import type { UsageDay } from '@/lib/analytics/types';
import { formatInt, formatShort } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage, type Frame } from './useStage';
import { cellCentre, layoutBoard, pathCell, type BoardLayout } from './layout';

/**
 * Snake Crawl. The snake walks a serpentine path over the board (every cell once, neighbours only), eats each active day's fruit and
 * leaves a glossy body piece there. The board comes from layout.ts, so it fills the stage at every range and width.
 */

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PATROL_CELLS_PER_SEC = 1.6;
const MAX_BODY = 34;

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
  /** Body strength (1 to 4) of each day, by its share of the busiest day. */
  strength: Uint8Array;
}

function prepare(days: UsageDay[], w: number, phone: boolean): Prepared {
  const layout = layoutBoard(days, w, phone);
  const board = layout.board;
  const n = board.cols * board.rows;
  const dayAt = new Int32Array(n).fill(-1);
  const tokensThrough = new Float64Array(n);
  const daysThrough = new Int32Array(n);
  const strength = new Uint8Array(days.length);
  let max = 0;
  for (const d of days) max = Math.max(max, d.tokens);
  for (let i = 0; i < days.length; i++) {
    const d = days[i]!;
    strength[i] = max > 0 ? 1 + Math.min(3, Math.floor((d.tokens / max) * 4)) : 1;
  }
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
  return { layout, n, dayAt, tokensThrough, daysThrough, introSec: introMs(days.length) / 1000, strength };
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

function draw(prep: Prepared, days: UsageDay[], picked: number | null, f: Frame) {
  const { ctx, w, h, p, t, dark, preview } = f;
  const ink = inkFor(dark);
  const l = prep.layout;
  const board = l.board;
  // Cells can be wider than tall on a short range; the drawn square is the smaller side, so nothing overlaps.
  const cell = Math.min(l.pitchX, l.pitchY);
  const sx = l.pitchX * l.fill;
  const sy = l.pitchY * l.fill;
  const size = cell * l.fill;
  // The snake itself is teal, so it never reads as one of the kinds of use in the pieces it leaves behind.
  const body = kindHue('check', dark);
  const eyeInk = dark ? '#11131c' : '#ffffff';
  const { s, dir, reach } = headAt(prep, p, t);
  // A soft spotlight behind the board on dark, so the glow of the fruit has something to light.
  if (dark && !preview) {
    const g = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, Math.max(w, h) * 0.7);
    g.addColorStop(0, 'rgba(125,149,255,0.10)');
    g.addColorStop(1, 'rgba(125,149,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  // Labels: weekday names at the left, months above the first week of each.
  if (!preview) {
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.muted;
    ctx.textBaseline = 'middle';
    for (const lab of l.labels) {
      ctx.fillText(lab.text, lab.x, lab.y);
    }
  }

  // The board: an empty cell wherever a day falls, so the empty days read as dim squares.
  ctx.fillStyle = ink.empty;
  for (let row = 0; row < board.rows; row++) {
    for (let col = 0; col < board.cols; col++) {
      const idx = row * board.cols + col;
      if ((board.dayAt[idx] ?? -1) < 0) continue;
      const c = cellCentre(l, col, row);
      ctx.beginPath();
      ctx.roundRect(c.x - sx / 2, c.y - sy / 2, sx, sy, cell * 0.16);
      ctx.fill();
    }
  }

  // Fruit: active days the head has not reached yet. Glow sized by use, with a slow pulse.
  const eatenUpTo = Math.floor(reach + 1e-6);
  const headFloor = Math.floor(s);
  for (let st = 0; st < prep.n; st++) {
    const day = prep.dayAt[st]!;
    if (day < 0 || st <= eatenUpTo) continue;
    const d = days[day]!;
    if (d.tokens <= 0) continue;
    const c = cellAtStep(l, st);
    const level = prep.strength[day]! / 4;
    const pulse = 1 + 0.07 * Math.sin(t * 3 + st * 0.7);
    const r = cell * (0.14 + 0.2 * level) * pulse;
    ctx.globalAlpha = 0.28 + 0.24 * level;
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r * 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = kindHue(dominantKind(d) ?? 'chat', dark);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.arc(c.x - r * 0.3, c.y - r * 0.3, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }

  // Body pieces left in eaten days: glossy, strength by use (four levels).
  for (let st = 0; st <= eatenUpTo && st < prep.n; st++) {
    const day = prep.dayAt[st]!;
    if (day < 0 || days[day]!.tokens <= 0) continue;
    const c = cellAtStep(l, st);
    const strength = prep.strength[day]!;
    const r = size * (0.2 + 0.08 * strength);
    ctx.globalAlpha = 0.5 + 0.15 * strength;
    ctx.fillStyle = kindHue(dominantKind(days[day]!) ?? 'chat', dark);
    ctx.beginPath();
    ctx.roundRect(c.x - r, c.y - r, r * 2, r * 2, r * 0.7);
    ctx.fill();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = dark ? '#ffffff' : '#ffffff';
    ctx.beginPath();
    ctx.arc(c.x - r * 0.3, c.y - r * 0.35, r * 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Burst: a few dots fly out of a fruit for a moment after it is eaten.
  for (let st = Math.max(0, headFloor - 4); st <= headFloor && st < prep.n; st++) {
    const day = prep.dayAt[st]!;
    if (day < 0 || st > eatenUpTo) continue;
    const k = Math.min(1, (s - st) / 0.9);
    if (k >= 1) continue;
    const c = cellAtStep(l, st);
    ctx.fillStyle = body;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const d = cell * (0.2 + 0.9 * k);
      ctx.globalAlpha = 1 - k;
      ctx.beginPath();
      ctx.arc(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, cell * 0.07 * (1 - k) + 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // The body: a tapered run of segments behind the head, following the path so every bend is round.
  const eatenInBody = Math.min(MAX_BODY, 6 + prep.daysThrough[Math.max(0, Math.min(prep.n - 1, Math.floor(reach)))]! / 2);
  const L = Math.max(4, Math.round(eatenInBody));
  const pts: Point[] = [];
  for (let j = 0; j <= L; j++) {
    const sj = s - dir * j;
    pts.push(pointAtStep(l, prep.n, sj));
  }
  const head = pts[0]!;
  const widthAt = (j: number) => cell * (0.2 + 0.34 * (1 - j / L));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let j = L - 1; j >= 0; j--) {
    const a = pts[j + 1]!;
    const b = pts[j]!;
    if (a.x === b.x && a.y === b.y) continue;
    ctx.strokeStyle = body;
    ctx.globalAlpha = 0.55 + 0.4 * (1 - j / L);
    ctx.lineWidth = widthAt(j);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    // Scales: a darker dot every third segment gives the body its pattern.
    if (j % 3 === 1) {
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = dark ? '#0b0d16' : '#0b1030';
      ctx.beginPath();
      ctx.arc(b.x, b.y, widthAt(j) * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // A bulge travels down the body from each fruit eaten recently: it sits where that fruit's segment is.
  for (let j = 1; j <= Math.min(L, 14); j++) {
    const st = Math.round(s - dir * j);
    if (st < 0 || st >= prep.n || st > eatenUpTo) continue;
    if (prep.dayAt[st]! < 0) continue;
    const q = pts[j]!;
    ctx.globalAlpha = 0.5 * (1 - j / 16);
    ctx.fillStyle = dark ? '#ffffff' : body;
    ctx.beginPath();
    ctx.arc(q.x, q.y, widthAt(j) * 0.72, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Head: eyes that look ahead, and a tongue that flicks.
  const ahead = pts[0]!.x === pts[1]!.x && pts[0]!.y === pts[1]!.y ? { x: 1, y: 0 } : { x: pts[0]!.x - pts[1]!.x, y: pts[0]!.y - pts[1]!.y };
  const len = Math.hypot(ahead.x, ahead.y) || 1;
  const fx = ahead.x / len;
  const fy = ahead.y / len;
  const px = -fy;
  const py = fx;
  const r = size * 0.64;
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(head.x, head.y, r, 0, Math.PI * 2);
  ctx.fill();
  // Tongue, out from the nose.
  const flick = Math.sin(t * 9) > 0.45 ? 1 : 0.2;
  const nose = { x: head.x + fx * r, y: head.y + fy * r };
  ctx.strokeStyle = kindHue('helper', dark);
  ctx.lineWidth = Math.max(1.4, cell * 0.06);
  ctx.beginPath();
  ctx.moveTo(nose.x, nose.y);
  ctx.lineTo(nose.x + fx * r * 0.8 * flick, nose.y + fy * r * 0.8 * flick);
  ctx.moveTo(nose.x + fx * r * 0.8 * flick, nose.y + fy * r * 0.8 * flick);
  ctx.lineTo(nose.x + (fx + px * 0.5) * r * 0.45 * flick, nose.y + (fy + py * 0.5) * r * 0.45 * flick);
  ctx.moveTo(nose.x + fx * r * 0.8 * flick, nose.y + fy * r * 0.8 * flick);
  ctx.lineTo(nose.x + (fx - px * 0.5) * r * 0.45 * flick, nose.y + (fy - py * 0.5) * r * 0.45 * flick);
  ctx.stroke();
  // Eyes, forward of centre, with pupils pushed ahead.
  for (const side of [-1, 1]) {
    const ex = head.x + fx * r * 0.42 + px * side * r * 0.42;
    const ey = head.y + fy * r * 0.42 + py * side * r * 0.42;
    ctx.fillStyle = eyeInk;
    ctx.beginPath();
    ctx.arc(ex, ey, r * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = dark ? '#ffffff' : '#ffffff';
    ctx.beginPath();
    ctx.arc(ex + fx * r * 0.07, ey + fy * r * 0.07, r * 0.07, 0, Math.PI * 2);
    ctx.fill();
  }

  // The picked day: an outline on its cell and a small label of its figures beside it.
  if (picked !== null) {
    const st = prep.n > 0 ? findStep(prep, picked) : -1;
    if (st >= 0) {
      const c = cellAtStep(l, st);
      ctx.strokeStyle = ink.text;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(c.x - sx / 2 - 3, c.y - sy / 2 - 3, sx + 6, sy + 6, cell * 0.3);
      ctx.stroke();
      if (!preview) {
        const d = days[picked]!;
        const text = `${d.day}: ${formatInt(d.tokens)} tokens`;
        ctx.font = '13px Inter, system-ui, sans-serif';
        const tw = ctx.measureText(text).width + 14;
        const bx = Math.max(4, Math.min(w - tw - 4, c.x - tw / 2));
        const by = c.y - sy / 2 - 30 > 4 ? c.y - sy / 2 - 30 : c.y + sy / 2 + 8;
        ctx.fillStyle = ink.panel;
        ctx.strokeStyle = ink.rule;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, tw, 24, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = ink.text;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + 7, by + 12);
      }
    }
  }

  // Score: tokens eaten so far, counting up with the snake.
  if (!preview) {
    const eatenTokens = prep.tokensThrough[Math.max(0, Math.min(prep.n - 1, Math.floor(reach)))] ?? 0;
    const eatenDays = prep.daysThrough[Math.max(0, Math.min(prep.n - 1, Math.floor(reach)))] ?? 0;
    const total = prep.n > 0 ? prep.tokensThrough[prep.n - 1] ?? 0 : 0;
    const totalDays = prep.daysThrough[prep.n - 1] ?? 0;
    ctx.font = '13px Inter, system-ui, sans-serif';
    ctx.fillStyle = ink.text;
    ctx.textBaseline = 'middle';
    ctx.fillText(`Eaten ${formatShort(eatenTokens)} tokens`, 10, h - 13);
    ctx.fillStyle = ink.muted;
    const right = `${eatenDays} of ${totalDays} active ${totalDays === 1 ? 'day' : 'days'} · ${formatShort(total)} in all`;
    ctx.textAlign = 'right';
    ctx.fillText(right, w - 10, h - 13);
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
