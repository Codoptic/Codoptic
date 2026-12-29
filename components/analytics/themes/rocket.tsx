'use client';

import { useCallback, useMemo, type PointerEvent } from 'react';
import type { UsageDay, UsageKind } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatInt, formatShort, gridLayout } from '../grid';
import { estMark } from '../figures';
import { inkFor, kindHue } from '../palette';
import { dayLabel, glow, noise, shade } from './paint';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage, type Frame } from './useStage';

/**
 * Rocket Ascent. The climb is the running total: the flight path rises with every token, from a launch pad through the clouds and
 * the blue sky into the thin air and out to space, where a planet's limb curves across the top. Each day is a station on the path,
 * lit in its kind's colour and sized by how busy it was. Stage separations mark the one-third and two-thirds points of the total.
 */

const TAU = Math.PI * 2;

export interface RocketGeo {
  w: number;
  h: number;
  /** Size of the rocket and everything drawn with it, relative to a desktop stage. */
  rs: number;
  /** The pad's top: where the rocket sits at lift-off. */
  ground: number;
  /** The top of the climb, in space. */
  top: number;
  /** Where the climb starts and ends, along the stage. */
  x0: number;
  x1: number;
}

/** The stage's height for a width: 320 to 520 on the Mac, up to 1.2 times the width on a phone, and 64 for the picker's preview. */
export function rocketHeight(w: number, phone: boolean, preview: boolean): number {
  if (preview) return 64;
  if (phone) return Math.round(Math.max(340, Math.min(w * 1.2, w * 1.3)));
  return Math.round(Math.min(520, Math.max(320, w * 0.42)));
}

export function rocketGeo(w: number, h: number, phone: boolean, preview: boolean): RocketGeo {
  const rs = preview ? 0.42 : phone ? 0.85 : 1.15;
  const ground = h - Math.max(preview ? 8 : 26, h * 0.1);
  // The nose must clear the top of the stage: the rocket is about 96 px tall at full size.
  const top = Math.max(preview ? 8 : 20, h * 0.24, preview ? 0 : 100 * rs);
  const x0 = w * (preview ? 0.14 : phone ? 0.2 : 0.17);
  const x1 = w * (preview ? 0.8 : phone ? 0.7 : 0.8);
  return { w, h, rs, ground, top, x0, x1 };
}

/** Where day `i` of `n` sits on the climb: across by its date, up by the running total to that day. */
export function rocketStation(g: RocketGeo, n: number, i: number, running: number, total: number): { x: number; y: number } {
  const across = n > 1 ? i / (n - 1) : 0.5;
  const up = total > 0 ? Math.min(1, running / total) : 0;
  return { x: g.x0 + (g.x1 - g.x0) * across, y: g.ground - (g.ground - g.top) * up };
}

/** The day nearest a point along the stage, so every day can be picked, even the empty ones. */
export function rocketDayAt(g: RocketGeo, n: number, x: number): number {
  if (n <= 1) return 0;
  const across = (x - g.x0) / Math.max(1, g.x1 - g.x0);
  return Math.max(0, Math.min(n - 1, Math.round(across * (n - 1))));
}

function mainKind(day: UsageDay): UsageKind {
  let best: UsageKind = 'chat';
  let most = 0;
  for (const k of USAGE_KINDS) {
    const v = day.byKind[k] ?? 0;
    if (v > most) {
      most = v;
      best = k;
    }
  }
  return best;
}

interface Prepared {
  running: Float64Array;
  total: number;
  kinds: UsageKind[];
  /** 0 to 1 by the busiest day; a day with no use is 0. */
  level: Float64Array;
  /** Indexes of the stage separations: the days where the climb passes a third and two thirds of the total. */
  separations: number[];
}

function prepare(days: UsageDay[]): Prepared {
  const running = new Float64Array(days.length);
  let run = 0;
  days.forEach((d, i) => {
    run += d.tokens;
    running[i] = run;
  });
  const total = run;
  const grid = gridLayout(days);
  const level = new Float64Array(days.length);
  for (const c of grid.cells) level[c.index] = c.level;
  const separations: number[] = [];
  for (const mark of [1 / 3, 2 / 3]) {
    const idx = Array.from(running).findIndex((v) => total > 0 && v >= total * mark);
    if (idx > 0 && !separations.includes(idx)) separations.push(idx);
  }
  return { running, total, kinds: days.map(mainKind), level, separations };
}

/** Thin-air, sky and cloud layers, from space at the top to the haze at the bottom. */
function sky(ctx: CanvasRenderingContext2D, g: RocketGeo, dark: boolean) {
  const grad = ctx.createLinearGradient(0, 0, 0, g.h);
  const stops: Array<[number, string]> = dark
    ? [
        [0, '#02030a'],
        [0.22, '#0a1433'],
        [0.38, '#1a3a80'],
        [0.58, '#2f6fcf'],
        [0.8, '#7fbfff'],
        [1, '#c9ecff'],
      ]
    : [
        [0, '#101a44'],
        [0.22, '#2b57a8'],
        [0.38, '#5d9be6'],
        [0.58, '#8ec8ff'],
        [0.8, '#d4efff'],
        [1, '#f0fbff'],
      ];
  for (const [at, colour] of stops) grad.addColorStop(at, colour);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, g.w, g.h);
}

function stars(ctx: CanvasRenderingContext2D, g: RocketGeo, t: number) {
  const area = g.h * 0.3;
  const count = Math.round((g.w * area) / 2200);
  for (let s = 0; s < count; s++) {
    const x = noise(s * 3.1 + 1) * g.w;
    const y = noise(s * 7.7 + 2) * area;
    const alpha = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (0.8 + noise(s) * 1.6) + s));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, s % 9 === 0 ? 2 * g.rs : 1.2 * g.rs, s % 9 === 0 ? 2 * g.rs : 1.2 * g.rs);
  }
  ctx.globalAlpha = 1;
}

/** A planet's limb, its top curving across the upper stage, with its atmosphere lit along the edge. */
function planet(ctx: CanvasRenderingContext2D, g: RocketGeo, dark: boolean) {
  const radius = g.w * 1.25;
  const top = g.h * 0.07;
  const cy = top + radius;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, g.w, g.h);
  ctx.clip();
  const body = ctx.createLinearGradient(0, top, 0, top + g.h * 0.45);
  body.addColorStop(0, dark ? '#2d78b8' : '#5fa6df');
  body.addColorStop(0.35, dark ? '#0e3159' : '#2d6aa8');
  body.addColorStop(1, dark ? '#06142a' : '#143a68');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(g.w / 2, cy, radius, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = dark ? 'rgba(127,216,255,0.85)' : 'rgba(210,240,255,0.9)';
  ctx.lineWidth = 3 * g.rs + 1;
  ctx.beginPath();
  ctx.arc(g.w / 2, cy, radius, 0, TAU);
  ctx.stroke();
  glow(ctx, g.w / 2, top + 4, g.w * 0.5, dark ? '#7fd8ff' : '#dff3ff', dark ? 0.45 : 0.6, g.h * 0.12);
  ctx.restore();
}

/** Clouds in banks, between the blue sky and the haze. Each is a cluster of puffs: a shaded base and a lit top, drifting slowly. */
function clouds(ctx: CanvasRenderingContext2D, g: RocketGeo, t: number, dark: boolean) {
  const band = [g.h * 0.6, g.h * 0.9];
  const count = Math.max(6, Math.round(g.w / 90));
  const lit = dark ? '#e6efff' : '#ffffff';
  const shadowed = dark ? '#8fa6d6' : '#c7d9ee';
  for (let c = 0; c < count; c++) {
    const x = ((noise(c * 5.3 + 9) * g.w + t * (3 + noise(c) * 5) * g.rs) % (g.w + 160)) - 80;
    const y = band[0]! + noise(c * 2.9 + 4) * (band[1]! - band[0]!);
    const size = (22 + noise(c + 11) * 26) * g.rs;
    const puffs = [
      [-1.1, 0.2, 0.9],
      [-0.2, -0.25, 1.1],
      [0.9, 0.15, 0.95],
      [0.3, 0.5, 0.8],
    ] as const;
    // The shaded base first, then the lit tops over it.
    for (const [dx, dy, k] of puffs) glow(ctx, x + dx * size, y + dy * size + size * 0.25, size * k, shadowed, dark ? 0.35 : 0.5, size * k * 0.7);
    for (const [dx, dy, k] of puffs) glow(ctx, x + dx * size, y + dy * size - size * 0.12, size * k * 0.8, lit, dark ? 0.4 : 0.9, size * k * 0.6);
  }
}

/** The launch pad: a platform, a lattice tower with a blinking light, and steam rolling off the pad. */
function pad(ctx: CanvasRenderingContext2D, g: RocketGeo, dark: boolean, t: number, flame: number) {
  const { rs, ground } = g;
  const x0 = g.x0;
  const deck = dark ? '#3a4152' : '#8b93a8';
  ctx.fillStyle = dark ? '#262c3c' : '#4d5569';
  ctx.fillRect(0, ground, g.w, g.h - ground);
  ctx.fillStyle = deck;
  ctx.fillRect(x0 - 46 * rs, ground - 8 * rs, 92 * rs, 8 * rs);
  // Tower to the left of the rocket: two legs and cross braces.
  const tx = x0 - 52 * rs;
  const th = 160 * rs;
  ctx.strokeStyle = dark ? '#7e8aa6' : '#4a5268';
  ctx.lineWidth = Math.max(1.5, 2.5 * rs);
  ctx.beginPath();
  ctx.moveTo(tx - 10 * rs, ground - 8 * rs);
  ctx.lineTo(tx - 4 * rs, ground - th);
  ctx.moveTo(tx + 10 * rs, ground - 8 * rs);
  ctx.lineTo(tx + 4 * rs, ground - th);
  for (let y = 0; y < th; y += 18 * rs) {
    const yy = ground - 8 * rs - y;
    const wdt = 10 * rs - (y / th) * 6 * rs;
    ctx.moveTo(tx - wdt, yy);
    ctx.lineTo(tx + wdt, yy - 12 * rs);
  }
  ctx.stroke();
  ctx.fillStyle = deck;
  ctx.fillRect(tx - 12 * rs, ground - th - 4 * rs, 24 * rs, 5 * rs);
  // The blinking light on the tower.
  const on = Math.sin(t * 3.2) > 0;
  if (on) glow(ctx, tx, ground - th - 8 * rs, 14 * rs, '#ff5a4d', 0.9);
  ctx.fillStyle = on ? '#ff5a4d' : dark ? '#5a2b33' : '#a14b4b';
  ctx.beginPath();
  ctx.arc(tx, ground - th - 8 * rs, 2.2 * rs, 0, TAU);
  ctx.fill();
  // Steam: puffs rising and rolling away from the pad, always on, heavier at lift-off.
  const steam = dark ? '#dfe7f6' : '#ffffff';
  for (let j = 0; j < 9; j++) {
    const age = (t * 0.55 + j / 9) % 1;
    const side = j % 2 === 0 ? -1 : 1;
    const x = x0 + side * age * 70 * rs * (0.5 + flame * 0.6);
    const y = ground - 6 * rs - age * 46 * rs;
    glow(ctx, x, y, (14 + age * 40) * rs, steam, (1 - age) * (dark ? 0.8 : 0.95));
  }
}

/**
 * A label on a soft dark panel, in light text. The panel keeps every label above 4.5:1 against the sky, in both modes. The caller sets the font.
 * Returns the width of the panel, so the caller can keep it inside the stage.
 */
function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: 'left' | 'right'): number {
  const pad = 6;
  const tw = ctx.measureText(text).width;
  const left = align === 'right' ? x - tw : x;
  ctx.fillStyle = 'rgba(8,12,28,0.74)';
  ctx.beginPath();
  ctx.roundRect(left - pad, y - 11, tw + pad * 2, 22, 6);
  ctx.fill();
  ctx.fillStyle = '#f2f6ff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left, y);
  return tw + pad * 2;
}

/** The rocket, its nozzle at the origin and its nose up the y axis. */
function rocket(ctx: CanvasRenderingContext2D, rs: number, dark: boolean, t: number, flame: number, beacon: boolean) {
  const bw = 12 * rs;
  const bh = 58 * rs;
  const nh = 22 * rs;
  const accent = dark ? '#ff7a4d' : '#e5563a';
  // Flame, in three layers: a soft glow, the body of the flame, and a hot white core. It flickers.
  if (flame > 0) {
    glow(ctx, 0, 6 * rs, 46 * rs, '#ff9a3d', 0.55 * flame);
    const f1 = (20 + 10 * Math.sin(t * 38) + 4 * Math.sin(t * 71)) * rs * flame;
    ctx.fillStyle = '#ff7a2d';
    ctx.beginPath();
    ctx.moveTo(-bw * 0.7, 2 * rs);
    ctx.quadraticCurveTo(-bw * 0.4, 2 * rs + f1 * 0.6, 0, 2 * rs + f1);
    ctx.quadraticCurveTo(bw * 0.4, 2 * rs + f1 * 0.6, bw * 0.7, 2 * rs);
    ctx.closePath();
    ctx.fill();
    const f2 = f1 * 0.62;
    ctx.fillStyle = '#ffd36b';
    ctx.beginPath();
    ctx.moveTo(-bw * 0.4, 2 * rs);
    ctx.quadraticCurveTo(0, 2 * rs + f2 * 0.8, bw * 0.4, 2 * rs);
    ctx.quadraticCurveTo(0, 2 * rs + f2, -bw * 0.4, 2 * rs);
    ctx.fill();
    ctx.fillStyle = '#fff8e6';
    ctx.beginPath();
    ctx.ellipse(0, 3 * rs, bw * 0.18, f2 * 0.3, 0, 0, TAU);
    ctx.fill();
  }
  // Fins: two swept triangles at the base, in the accent colour, lit on the left.
  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? shade(accent, 0.2) : shade(accent, -0.3);
    ctx.beginPath();
    ctx.moveTo(side * bw * 0.9, -bh * 0.42);
    ctx.lineTo(side * (bw + 13 * rs), -6 * rs);
    ctx.lineTo(side * (bw + 13 * rs), 0);
    ctx.lineTo(side * bw * 0.85, -2 * rs);
    ctx.closePath();
    ctx.fill();
  }
  // Nozzle.
  ctx.fillStyle = dark ? '#2b2f3a' : '#49505f';
  ctx.beginPath();
  ctx.moveTo(-bw * 0.5, -2 * rs);
  ctx.lineTo(bw * 0.5, -2 * rs);
  ctx.lineTo(bw * 0.85, 5 * rs);
  ctx.lineTo(-bw * 0.85, 5 * rs);
  ctx.closePath();
  ctx.fill();
  // Body: a capsule-like tube with a rounded nose, shaded so the left side is lit from the top left.
  const body = ctx.createLinearGradient(-bw, 0, bw, 0);
  body.addColorStop(0, '#ffffff');
  body.addColorStop(0.3, '#e4e9f3');
  body.addColorStop(0.7, '#a7b2c8');
  body.addColorStop(1, '#6b7892');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(-bw, -2 * rs);
  ctx.lineTo(-bw, -bh);
  ctx.quadraticCurveTo(-bw, -bh - nh * 0.45, 0, -bh - nh);
  ctx.quadraticCurveTo(bw, -bh - nh * 0.45, bw, -bh);
  ctx.lineTo(bw, -2 * rs);
  ctx.closePath();
  ctx.fill();
  // The nose cone in the accent colour.
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(-bw, -bh + 2 * rs);
  ctx.quadraticCurveTo(-bw, -bh - nh * 0.45, 0, -bh - nh);
  ctx.quadraticCurveTo(bw, -bh - nh * 0.45, bw, -bh + 2 * rs);
  ctx.closePath();
  ctx.fill();
  // A band of the accent colour round the body, and a porthole with its glint.
  ctx.fillStyle = accent;
  ctx.fillRect(-bw, -bh * 0.52, bw * 2, 3 * rs);
  ctx.fillStyle = shade(accent, -0.25);
  ctx.fillRect(-bw, -bh * 0.52 + 3 * rs, bw * 2, 2 * rs);
  const win = ctx.createRadialGradient(-bw * 0.3, -bh * 0.8, 0, 0, -bh * 0.75, bw * 0.42);
  win.addColorStop(0, '#dff7ff');
  win.addColorStop(0.4, '#5bc6f0');
  win.addColorStop(1, '#0b2c4d');
  ctx.fillStyle = win;
  ctx.beginPath();
  ctx.arc(0, -bh * 0.75, bw * 0.42, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#2b3550';
  ctx.lineWidth = 1.2 * rs;
  ctx.stroke();
  // The navigation beacon on the nose.
  if (beacon) {
    glow(ctx, 0, -bh - nh, 14 * rs, '#ff5a4d', 0.9);
    ctx.fillStyle = '#ff5a4d';
    ctx.beginPath();
    ctx.arc(0, -bh - nh * 0.9, 2 * rs, 0, TAU);
    ctx.fill();
  }
}

/** Exhaust sparks from the nozzle, falling away as they cool. */
function sparks(ctx: CanvasRenderingContext2D, rs: number, t: number, flame: number) {
  for (let s = 0; s < 14; s++) {
    const life = (t * 1.6 + s / 14) % 1;
    const x = (noise(s * 1.7) - 0.5) * 16 * rs * life;
    const y = 10 * rs + life * 46 * rs * (0.5 + noise(s + 3)) + life * life * 40 * rs;
    ctx.globalAlpha = (1 - life) * flame;
    ctx.fillStyle = life < 0.4 ? '#fff0b8' : '#ffb35c';
    ctx.beginPath();
    ctx.arc(x, y, (1.6 + noise(s + 8) * 1.4) * rs * (1 - life * 0.5), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** A booster that has come away at a stage separation: it tumbles down and out of the picture. */
function booster(ctx: CanvasRenderingContext2D, rs: number, at: { x: number; y: number }, age: number, dark: boolean) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, 1 - age * 0.9);
  ctx.translate(at.x + age * 36 * rs, at.y + age * age * 90 * rs);
  ctx.rotate(age * 2.6);
  ctx.scale(0.6, 0.6);
  rocket(ctx, rs, dark, 0, 0, false);
  ctx.restore();
}

function RocketStage({ report, dark, reduced, phone, preview, picked, onPick, replayToken }: StageProps) {
  const days = report.days;
  const prep = useMemo(() => prepare(days), [days]);
  const enterMs = Math.round(Math.min(5500, Math.max(2400, days.length * 20 + 1500)));
  const enterSec = enterMs / 1000;

  const heightFor = useCallback((w: number) => rocketHeight(w, phone, Boolean(preview)), [phone, preview]);

  const draw = useCallback(
    (f: Frame) => {
      const { ctx, w, h, p, t, dark: isDark, phone: isPhone, preview: isPreview } = f;
      const ink = inkFor(isDark);
      const g = rocketGeo(w, h, isPhone, isPreview);
      const n = days.length;
      sky(ctx, g, isDark);
      if (!isPreview) {
        stars(ctx, g, t);
        planet(ctx, g, isDark);
        clouds(ctx, g, t, isDark);
      }
      pad(ctx, g, isDark, t, Math.max(0.3, 1 - p));

      // The climb so far. A station per day; the day the rocket has reached is lit, the rest of the path is faint.
      const k = p * Math.max(0, n - 1);
      const k0 = Math.min(n - 1, Math.floor(k));
      const frac = Math.min(1, k - Math.floor(k));
      const stationAt = (i: number) => rocketStation(g, n, i, prep.running[i] ?? 0, prep.total);
      const here = n > 0 ? stationAt(k0) : { x: g.x0, y: g.ground };
      const next = n > 1 ? stationAt(Math.min(n - 1, k0 + 1)) : here;
      const rx = here.x + (next.x - here.x) * frac;
      const ry = here.y + (next.y - here.y) * frac;
      const vNow = n > 0 ? (prep.total > 0 ? (prep.running[k0]! + ((prep.running[Math.min(n - 1, k0 + 1)] ?? 0) - (prep.running[k0] ?? 0)) * frac) : 0) : 0;

      // The flight path: solid where the rocket has been, faint where it is still to go.
      const pathTo = (limit: number, style: string, width: number, dash: number[]) => {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(g.x0, g.ground);
        for (let i = 0; i <= limit && i < n; i++) {
          const s = stationAt(i);
          ctx.lineTo(s.x, s.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };
      if (n > 0) {
        pathTo(n - 1, isDark ? 'rgba(200,225,255,0.22)' : 'rgba(255,255,255,0.45)', 1.5 * g.rs, [4, 5]);
      }
      // The trail: a wide, soft smoke behind the rocket that spreads as it ages and fades, coloured by each day's kind, with a bright
      // core at the engine. It stays where the rocket has been.
      if (n > 0 && !isPreview) {
        const from = Math.max(0, k0 - 150);
        for (let i = from; i <= k0; i++) {
          const s = stationAt(i);
          const age = (k0 - i) / 150;
          const colour = (days[i]?.tokens ?? 0) > 0 ? kindHue(prep.kinds[i] ?? 'chat', isDark) : isDark ? '#c9d6f0' : '#ffffff';
          glow(ctx, s.x, s.y, (16 + age * 40) * g.rs, colour, (isDark ? 0.72 : 0.78) * (1 - age * 0.8));
        }
        for (let i = Math.max(0, k0 - 10); i <= k0; i++) {
          const s = stationAt(i);
          glow(ctx, s.x, s.y, 7 * g.rs, '#ffffff', 0.95);
        }
      }
      // Stations: one for each day with use, sized by how busy it was and coloured by its kind.
      if (n > 0) {
        for (let i = 0; i < n; i++) {
          const day = days[i]!;
          if (day.tokens <= 0) continue;
          const s = stationAt(i);
          const passed = i <= k0;
          const r = (2.2 + 4.5 * (prep.level[i] ?? 0)) * (isPreview ? 0.8 : g.rs);
          ctx.globalAlpha = passed ? 0.95 : 0.4;
          ctx.fillStyle = kindHue(prep.kinds[i] ?? 'chat', isDark);
          ctx.beginPath();
          ctx.arc(s.x, s.y, r, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      // The altitude scale, in tokens, on the right.
      if (!isPreview && prep.total > 0) {
        ctx.font = `${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'right';
        for (const frac2 of [0, 0.25, 0.5, 0.75, 1]) {
          const y = g.ground - (g.ground - g.top) * frac2;
          ctx.strokeStyle = isDark ? 'rgba(200,215,255,0.35)' : 'rgba(10,30,70,0.3)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(w - 12, y);
          ctx.lineTo(w - 4, y);
          ctx.stroke();
          tag(ctx, formatShort(prep.total * frac2), w - 16, y, 'right');
        }
        ctx.textAlign = 'left';
      }
      // Stage separations: a dashed mark on the path, a label once the climb has passed it, and the booster falling away.
      prep.separations.forEach((idx, s) => {
        if (isPreview) return;
        const st = stationAt(idx);
        ctx.strokeStyle = isDark ? 'rgba(255,209,102,0.8)' : 'rgba(160,80,0,0.7)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(st.x, st.y);
        ctx.lineTo(st.x, st.y + 26 * g.rs);
        ctx.stroke();
        ctx.setLineDash([]);
        if (k0 >= idx) {
          const since = (p - idx / Math.max(1, n - 1)) * 4;
          if (since > 0 && since < 1.2) booster(ctx, g.rs, st, Math.min(1, since), isDark);
          ctx.font = `${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
          // Written above and to the left, where the climb has not yet been; to the right when the left has no room.
          const label = `Stage ${s + 1} separates`;
          const lw = ctx.measureText(label).width + 12;
          const toLeft = st.x - 10 - lw >= 4;
          tag(ctx, label, toLeft ? st.x - 10 : st.x + 10, st.y - 12, toLeft ? 'right' : 'left');
        }
      });
      // The rocket: on the pad at lift-off, then climbing along the path, then floating at the top.
      const drift = p >= 1 ? 1 : 0;
      const x = rx + drift * Math.sin(t * 0.7) * 4 * g.rs;
      const y = ry + drift * Math.sin(t * 1.1) * 3 * g.rs;
      const dx = next.x - here.x;
      const dy = next.y - here.y;
      // It leans with the path but never lies down: a shallow stretch still reads as a climb.
      const lean = Math.max(-0.36, Math.min(0.36, Math.atan2(dx, -dy || -1) * 0.5));
      const angle = p >= 1 ? Math.sin(t * 0.5) * 0.05 : lean;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      if (p >= 1) glow(ctx, 0, -30 * g.rs, 70 * g.rs, isDark ? '#9fc8ff' : '#ffffff', isDark ? 0.22 : 0.3);
      rocket(ctx, g.rs, isDark, t, p >= 1 ? 0 : Math.max(0.6, 1 - p * 0.4), p >= 1 && Math.sin(t * 5) > 0.2);
      if (p < 1) sparks(ctx, g.rs, t, 1);
      ctx.restore();

      if (isPreview) return;
      // The picked day: its station ringed and named.
      if (picked !== null && picked >= 0 && picked < n) {
        const s = stationAt(picked);
        ctx.strokeStyle = ink.text;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 8 * g.rs + 3, 0, TAU);
        ctx.stroke();
        const d = days[picked]!;
        dayLabel(ctx, `${d.day}: ${formatInt(d.tokens)} tokens${estMark([d])}`, s.x, s.y, w, ink);
      }
      // Readouts: the altitude now, and the total in all.
      ctx.font = `${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      const readout = `Altitude ${formatShort(vNow)} tokens${estMark(days)}`;
      const rw = ctx.measureText(readout).width + 16;
      ctx.fillStyle = isDark ? 'rgba(11,16,34,0.82)' : 'rgba(255,255,255,0.88)';
      ctx.beginPath();
      ctx.roundRect(8, 8, rw, 26, 7);
      ctx.fill();
      ctx.fillStyle = isDark ? '#e4ebfa' : '#0e1a3a';
      ctx.fillText(readout, 16, 21);
      ctx.textAlign = 'right';
      // On the pad, so white for both modes: the muted ink is too faint there.
      tag(ctx, `${formatInt(prep.total)} tokens${estMark(days)} in all`, w - 12, h - 12, 'right');
      ctx.textAlign = 'left';
    },
    // The painting reads the report, the picked day and the layout, and nothing else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, prep, picked, reduced, enterSec],
  );

  const { ref, size } = useStage({ aspect: 1.6, heightFor, enterMs, idle: true, reduced, replayToken, dark, phone, preview: Boolean(preview), draw });

  const pointAt = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const { w, h } = size.current;
    if (w <= 0 || days.length === 0) return;
    const g = rocketGeo(w, h, phone, Boolean(preview));
    onPick(rocketDayAt(g, days.length, x));
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Rocket ascent: the climb is the running total, from the launch pad to space. Each busy day is a station on the path. The altitude scale and figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={pointAt}
      onPointerLeave={() => onPick(null)}
      onPointerDown={pointAt}
    />
  );
}

export const rocketAscent: AnalyticsTheme = {
  id: 'rocket',
  name: 'Rocket Ascent',
  blurb: 'The running total climbs; busy days are stations on the way',
  Stage: RocketStage,
  chart: { barRadius: 0, barEase: 'cubic-bezier(0.16, 1, 0.3, 1)', lineDash: [], lineGlow: true },
};
