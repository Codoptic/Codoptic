'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { UsageDay, UsageKind } from '@/lib/analytics/types';
import { formatInt, gridLayout } from '../grid';
import { inkFor, kindHue } from '../palette';
import { seeded } from '../sample';
import { dayLabel, glow, noise } from './paint';
import { useStage, type Frame } from './useStage';
import type { AnalyticsTheme, StageProps } from './types';

/**
 * Constellation. Each week (or each few days on a short range) is a figure of stars in the sky: an active day is a bright star with
 * cross-shaped flares, sized by its strength and coloured by its main kind; the days of a figure are joined by fine lines, drawn in the
 * order of their dates. A comet flies through the stars in date order during the entrance and lights each one as it passes. After that
 * the stars twinkle, the three depths of background stars drift at different speeds, and a shooting star crosses now and then.
 * Light mode is an engraved star chart on pale paper.
 *
 * `skyLayout` is pure: where each day sits, how big it is and which figures are drawn. The stage and its tests both use it.
 */

const DUST_LAYERS = [
  { count: 170, speed: 2, r: 0.5, alpha: 0.32 },
  { count: 90, speed: 6, r: 0.8, alpha: 0.5 },
  { count: 34, speed: 13, r: 1.15, alpha: 0.72 },
] as const;

/** Nebula clouds: where, how wide (a fraction of the stage width) and which kind's hue. */
const NEBULAE: readonly { x: number; y: number; r: number; kind: UsageKind }[] = [
  { x: 0.16, y: 0.3, r: 0.3, kind: 'research' },
  { x: 0.74, y: 0.2, r: 0.26, kind: 'diagram' },
  { x: 0.52, y: 0.8, r: 0.36, kind: 'voice' },
  { x: 0.92, y: 0.7, r: 0.2, kind: 'check' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHOOT_EVERY = 9;
const SHOOT_FOR = 1.1;

export interface SkyStar {
  /** Index into `report.days`. */
  index: number;
  x: number;
  y: number;
  /** Drawn radius of the star's core, in px. Empty days get a faint dot. */
  r: number;
  /** 0 for an empty day, else 1 (weakest quarter) to 4 (strongest quarter). */
  strength: number;
  kind: UsageKind;
  /** Which figure the star belongs to. */
  group: number;
}

export interface SkySegment {
  a: number;
  b: number;
  /** Position of `b` among the active stars, so the line draws as the comet reaches it. */
  at: number;
}

export interface SkyLabel {
  text: string;
  x: number;
  y: number;
}

export interface SkyLayout {
  stars: SkyStar[];
  /** Day indexes of the active days, in date order: the comet's route. */
  order: number[];
  segments: SkySegment[];
  labels: SkyLabel[];
  /** How many figures the range is split into. */
  figures: number;
  /** Scale of the stars against the figure size (1 on a large stage). */
  scale: number;
  /** Figure cells, for the drift and for the tests. */
  cells: { x: number; y: number; w: number; h: number }[];
}

/** A figure holds a week, or a few days on a short range (3 under a week, 4 under a month). */
export function figureSize(days: number): number {
  if (days <= 7) return 3;
  if (days <= 30) return 4;
  return 0;
}

/** Columns of figures that make the cells closest to a wide-ish shape (a figure is wider than it is tall). */
function pickColumns(n: number, w: number, h: number): number {
  let best = 1;
  let bestScore = Infinity;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const cellRatio = w / c / (h / rows);
    const score = Math.abs(Math.log(cellRatio / 1.7)) + (c * rows - n) * 0.02;
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/** Strength in quarters of the active days, as the snake does it: one busy day cannot flatten the others. */
function strengths(days: UsageDay[]): number[] {
  const tokens = days.map((d) => d.tokens).filter((t) => t > 0).sort((a, b) => a - b);
  const q = (f: number) => tokens[Math.min(tokens.length - 1, Math.floor(tokens.length * f))] ?? 0;
  const bounds = tokens.length ? [q(0.25), q(0.5), q(0.75)] : [];
  return days.map((d) => (d.tokens > 0 ? 1 + bounds.filter((b) => d.tokens > b).length : 0));
}

function dominantKind(day: UsageDay): UsageKind {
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

const MONTH_LABELS_ONLY_FROM = 180;

export function skyLayout(days: UsageDay[], w: number, h: number, phone: boolean): SkyLayout {
  const pad = phone ? 10 : 18;
  const footer = 24;
  const innerW = Math.max(1, w - pad * 2);
  const innerH = Math.max(1, h - pad * 2 - footer);
  const chunk = figureSize(days.length);
  const weekCol = chunk ? null : gridLayout(days).cells.map((c) => c.col);
  const groupOf = (i: number) => (chunk ? Math.floor(i / chunk) : (weekCol?.[i] ?? 0));
  let figures = 0;
  for (let i = 0; i < days.length; i++) figures = Math.max(figures, groupOf(i) + 1);
  const members: number[][] = Array.from({ length: figures }, () => []);
  for (let i = 0; i < days.length; i++) members[groupOf(i)]!.push(i);

  const columns = figures > 0 ? pickColumns(figures, innerW, innerH) : 1;
  const rows = Math.max(1, Math.ceil(figures / columns));
  const cw = innerW / columns;
  const ch = innerH / rows;
  const scale = Math.max(phone ? 0.6 : 0.8, Math.min(1.8, Math.min(cw, ch) / 78));
  const labelH = 17;

  const strength = strengths(days);
  const stars: SkyStar[] = new Array(days.length);
  const labels: SkyLabel[] = [];
  const cells: SkyLayout['cells'] = [];
  const dayColourKind: UsageKind[] = days.map(dominantKind);
  let previousMonth = -1;

  for (let g = 0; g < figures; g++) {
    const gx = pad + (g % columns) * cw;
    const gy = pad + Math.floor(g / columns) * ch;
    cells.push({ x: gx, y: gy, w: cw, h: ch });
    const list = members[g]!;
    list.forEach((i, k) => {
      const day = days[i]!;
      const s = strength[i]!;
      // Inside a week the x of a star is its weekday; in a short figure, its place in the run.
      const weekdayX = chunk ? (list.length <= 1 ? 0.5 : 0.12 + (0.76 * k) / (list.length - 1)) : 0.1 + 0.8 * (new Date(`${day.day}T00:00:00Z`).getUTCDay() / 6);
      // Each figure bends its own way: a slow wave in time with noise on top, so no two figures are the same ribbon.
      const bend = 0.5 + 0.36 * Math.sin(i * 1.05 + g * 2.3) + 0.28 * (noise(i * 2.3 + 1.7) - 0.5);
      const ly = Math.min(0.94, Math.max(0.06, bend));
      const x = gx + weekdayX * cw;
      const y = gy + 8 + ly * (ch - labelH - 12);
      const r = s === 0 ? 0.9 * scale : (2.1 + 1.25 * s) * scale;
      stars[i] = { index: i, x, y, r, strength: s, kind: dayColourKind[i]!, group: g };
    });
    // The label sits under the figure: a month name where the month changes, or the date of the figure's first day.
    const first = days[list[0] ?? 0];
    if (first) {
      const month = Number(first.day.slice(5, 7)) - 1;
      const day = Number(first.day.slice(8, 10));
      const monthOnly = days.length >= MONTH_LABELS_ONLY_FROM;
      if (!monthOnly || month !== previousMonth) {
        labels.push({ text: monthOnly ? MONTHS[month]! : `${MONTHS[month]} ${day}`, x: gx + 2, y: gy + ch - 4 });
      }
      previousMonth = month;
    }
  }

  const order: number[] = [];
  for (let i = 0; i < days.length; i++) if (days[i]!.tokens > 0) order.push(i);
  const segments: SkySegment[] = [];
  for (let j = 1; j < order.length; j++) {
    const a = order[j - 1]!;
    const b = order[j]!;
    if (stars[a]!.group === stars[b]!.group) segments.push({ a, b, at: j });
  }
  return { stars, order, segments, labels, figures, scale, cells };
}

// Painted once per size and mode: the gradient sky (or paper), the Milky Way and the nebula clouds.
function paintBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, dark: boolean) {
  if (dark) {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#03040b');
    sky.addColorStop(0.55, '#080b1e');
    sky.addColorStop(1, '#131a3c');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    // The Milky Way: a soft band of many faint glows along a diagonal.
    const rand = seeded(91);
    for (let k = 0; k < 900; k++) {
      const u = rand() * 1.3 - 0.15;
      const across = (rand() + rand() + rand() - 1.5) * 0.2 * h;
      glow(ctx, u * w, h * (0.92 - 0.82 * u) + across, 10 + rand() * 22, '#c3ccff', 0.03 + rand() * 0.035);
    }
    for (const n of NEBULAE) {
      glow(ctx, n.x * w, n.y * h, n.r * w, kindHue(n.kind, true), 0.22);
      glow(ctx, n.x * w + n.r * w * 0.3, n.y * h - n.r * h * 0.2, n.r * w * 0.5, kindHue(n.kind, true), 0.16);
    }
  } else {
    const paper = ctx.createLinearGradient(0, 0, w, h);
    paper.addColorStop(0, '#f7f2e4');
    paper.addColorStop(1, '#e8dfc8');
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, w, h);
    // Engraved lines: a fine grid and a double frame.
    ctx.strokeStyle = '#c9bd9c';
    ctx.lineWidth = 0.6;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    for (let x = 36; x < w; x += 36) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 36; y < h; y += 36) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#a99c78';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(6.5, 6.5, w - 13, h - 13);
    ctx.lineWidth = 0.6;
    ctx.strokeRect(10.5, 10.5, w - 21, h - 21);
    const rand = seeded(91);
    for (let k = 0; k < 500; k++) {
      const u = rand() * 1.3 - 0.15;
      const across = (rand() + rand() + rand() - 1.5) * 0.2 * h;
      glow(ctx, u * w, h * (0.92 - 0.82 * u) + across, 10 + rand() * 22, '#bfb497', 0.035 + rand() * 0.03);
    }
    for (const n of NEBULAE) glow(ctx, n.x * w, n.y * h, n.r * w, kindHue(n.kind, false), 0.09);
  }
}

function ConstellationStage({ report, dark, reduced, phone, preview, picked, onPick, replayToken }: StageProps) {
  // The picker's small picture holds a few figures, not a year of them.
  const days = useMemo(() => (preview ? report.days.slice(-20) : report.days), [preview, report.days]);
  const memo = useRef<{ days: UsageDay[]; key: string; sky: SkyLayout } | null>(null);
  const backdrop = useRef<{ key: string; canvas: HTMLCanvasElement | null } | null>(null);

  const skyAt = useCallback(
    (w: number, h: number) => {
      const key = `${w}x${h}x${phone}`;
      if (!memo.current || memo.current.days !== days || memo.current.key !== key) memo.current = { days, key, sky: skyLayout(days, w, h, phone) };
      return memo.current.sky;
    },
    [days, phone],
  );

  // Dust in three depths, from a seed so the sky is the same every time.
  const dust = useMemo(() => {
    const rand = seeded(days.length + 7);
    return DUST_LAYERS.flatMap((layer, depth) => Array.from({ length: layer.count }, () => ({ x: rand(), y: rand(), depth, phase: rand() * 6.28 })));
  }, [days.length]);

  const draw = useCallback(
    (f: Frame) => {
      const { ctx, w, h, p, t, dark: isDark, phone: isPhone, preview: isPreview } = f;
      const ink = inkFor(isDark);
      const sky = skyAt(w, h);

      // Backdrop: painted once per size and mode, then copied.
      const key = `${Math.round(w)}x${Math.round(h)}x${isDark}`;
      if (!backdrop.current || backdrop.current.key !== key) {
        const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
        const bctx = canvas?.getContext('2d') ?? null;
        if (canvas && bctx) {
          const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
          bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          paintBackdrop(bctx, w, h, isDark);
        }
        backdrop.current = { key, canvas };
      }
      const bg = backdrop.current.canvas;
      if (bg) ctx.drawImage(bg, 0, 0, w, h);
      else {
        ctx.fillStyle = ink.ground;
        ctx.fillRect(0, 0, w, h);
      }

      // Parallax: three depths of dust drift at different speeds and wrap at the edges.
      for (const d of dust) {
        const layer = DUST_LAYERS[d.depth]!;
        const x = (((d.x * w - layer.speed * t) % w) + w) % w;
        const twinkle = d.depth === 2 ? 0.8 + 0.2 * Math.sin(t * 1.4 + d.phase) : 1;
        ctx.globalAlpha = layer.alpha * twinkle * (isDark ? 1 : 0.6);
        ctx.fillStyle = isDark ? '#dfe5ff' : ink.muted;
        ctx.beginPath();
        ctx.arc(x, d.y * h, layer.r * (isPhone ? 1 : 1.1), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // The comet: its place along the route, from the first active day to the last.
      const active = sky.order.length;
      const travel = p * active;
      const litBy = (order: number) => Math.max(0, Math.min(1, travel - order));
      const drift = (group: number) => ({ dx: Math.sin(t * 0.13 + group * 0.9) * 1.2, dy: Math.cos(t * 0.11 + group * 1.3) * 1.0 });
      const at = (i: number) => {
        const s = sky.stars[i]!;
        const d = drift(s.group);
        return { x: s.x + d.dx, y: s.y + d.dy };
      };

      // Figures: lines drawn in date order, each one as the comet reaches its end.
      const lineColour = isDark ? '#aebcff' : '#2c3766';
      ctx.strokeStyle = lineColour;
      ctx.lineWidth = isDark ? 1 : 0.9;
      for (const seg of sky.segments) {
        const k = Math.max(0, Math.min(1, travel - (seg.at - 1)));
        if (k <= 0) continue;
        const a = at(seg.a);
        const b = at(seg.b);
        ctx.globalAlpha = (isDark ? 0.55 : 0.7) * Math.min(1, k * 1.5);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Empty days: a faint dot, so every day of the range is on the sky.
      ctx.fillStyle = isDark ? '#6e7596' : ink.muted;
      for (const s of sky.stars) {
        if (s.strength > 0) continue;
        const q = at(s.index);
        ctx.globalAlpha = isDark ? 0.5 : 0.45;
        ctx.beginPath();
        ctx.arc(q.x, q.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Active stars: lit as the comet passes them, with cross flares sized by strength.
      for (let j = 0; j < active; j++) {
        const s = sky.stars[sky.order[j]!]!;
        const lit = litBy(j);
        if (lit <= 0) continue;
        const q = at(s.index);
        const colour = kindHue(s.kind, isDark);
        const twinkle = 0.86 + 0.14 * Math.sin(t * 2.1 + j * 1.7);
        const alpha = lit * twinkle;
        const flare = s.r * (1.7 + 0.4 * s.strength);
        if (isDark) glow(ctx, q.x, q.y, s.r * 4.2, colour, 0.7 * alpha);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 0.8;
        ctx.globalAlpha = (isDark ? 0.7 : 0.8) * alpha;
        ctx.beginPath();
        ctx.moveTo(q.x - flare, q.y);
        ctx.lineTo(q.x + flare, q.y);
        ctx.moveTo(q.x, q.y - flare);
        ctx.lineTo(q.x, q.y + flare);
        ctx.stroke();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = isDark ? '#ffffff' : colour;
        ctx.beginPath();
        ctx.arc(q.x, q.y, s.r * 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Month names beside each figure.
      if (!isPreview) {
        ctx.font = '13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = isDark ? '#a3a9bd' : ink.muted;
        for (const lb of sky.labels) ctx.fillText(lb.text, lb.x, lb.y);
      }

      // The comet with a short tail through the last stars it passed.
      if (p < 1 && active > 0) {
        const head = Math.min(active - 1e-3, Math.max(0, travel));
        const k0 = Math.floor(head);
        const tail = [];
        for (let j = Math.max(0, k0 - 12); j <= k0; j++) tail.push(j);
        ctx.lineCap = 'round';
        for (let n = 1; n < tail.length; n++) {
          const a = at(sky.order[tail[n - 1]!]!);
          const b = at(sky.order[tail[n]!]!);
          ctx.strokeStyle = isDark ? '#ffffff' : '#c2791b';
          ctx.lineWidth = 0.6 + n * 0.25;
          ctx.globalAlpha = Math.min(0.85, 0.05 + 0.07 * n);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
        ctx.globalAlpha = 1;
        const hx = at(sky.order[k0]!);
        const next = at(sky.order[Math.min(active - 1, k0 + 1)]!);
        const frac = head - k0;
        const cx = hx.x + (next.x - hx.x) * frac;
        const cy = hx.y + (next.y - hx.y) * frac;
        glow(ctx, cx, cy, 34 * (isPhone ? 0.8 : 1), isDark ? '#fff3d6' : '#e0a040', isDark ? 1 : 0.7);
        ctx.fillStyle = isDark ? '#ffffff' : '#7a4a10';
        ctx.beginPath();
        ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // A shooting star now and then, once the entrance is over.
      if (p >= 1 && !isPreview && !reduced) {
        const cycle = Math.floor(t / SHOOT_EVERY);
        const phase = t - cycle * SHOOT_EVERY;
        if (phase < SHOOT_FOR) {
          const s = phase / SHOOT_FOR;
          const x0 = w * (0.1 + 0.6 * noise(cycle * 3.1));
          const y0 = h * (0.06 + 0.3 * noise(cycle * 7.7));
          const hx = x0 + s * w * 0.26;
          const hy = y0 + s * h * 0.2;
          const grad = ctx.createLinearGradient(hx - w * 0.12, hy - h * 0.09, hx, hy);
          grad.addColorStop(0, isDark ? 'rgba(255,255,255,0)' : 'rgba(40,50,90,0)');
          grad.addColorStop(1, isDark ? 'rgba(255,255,255,0.9)' : 'rgba(40,50,90,0.8)');
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(hx - w * 0.12, hy - h * 0.09);
          ctx.lineTo(hx, hy);
          ctx.stroke();
        }
      }

      // The picked day: a ring and its label.
      if (picked !== null) {
        const s = sky.stars[picked];
        if (s) {
          const q = at(picked);
          ctx.strokeStyle = ink.accent;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(q.x, q.y, Math.max(7, s.r * 3.4), 0, Math.PI * 2);
          ctx.stroke();
          if (!isPreview) {
            const day = days[picked]!;
            dayLabel(ctx, `${day.day}: ${formatInt(day.tokens)} tokens`, q.x, q.y - 14, w, ink);
          }
        }
      }
    },
    [skyAt, dust, days, picked, reduced],
  );

  const heightFor = useCallback(
    (w: number) => (preview ? 64 : phone ? Math.max(300, Math.min(500, w * 1.3)) : Math.max(320, Math.min(520, w * 0.36))),
    [phone, preview],
  );

  const { ref, size } = useStage({ aspect: 2.8, heightFor, enterMs: phone ? 3000 : 3800, idle: true, reduced, replayToken, dark, phone, preview, draw });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = size.current;
    if (w <= 0) return;
    const sky = skyAt(w, h);
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    let best: number | null = null;
    let bestD = Math.max(10, (phone ? 16 : 12) * sky.scale);
    for (const s of sky.stars) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < bestD) {
        best = s.index;
        bestD = d;
      }
    }
    if (best !== null) onPick(best);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Constellation: a star for each active day, brighter for more use, with the days of each week joined into a figure. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    />
  );
}

export const constellation: AnalyticsTheme = {
  id: 'constellation',
  name: 'Constellation',
  blurb: 'Active days are stars, and each week is a figure in the sky',
  Stage: ConstellationStage,
  chart: { barRadius: 4, barEase: 'ease-out', lineDash: [], lineGlow: true },
};
