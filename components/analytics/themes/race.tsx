'use client';

import { useCallback, useMemo, type PointerEvent } from 'react';
import type { UsageDay, UsageKind, UsageReport } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatInt, formatShort, shareRound } from '../grid';
import { estMark } from '../figures';
import { inkFor, kindHue, modelHue, type Ink } from '../palette';
import { ball, dayLabel, easeOut, glow, noise, shade, shadow } from './paint';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage, type Frame } from './useStage';
import { shortModel } from '@/lib/code-space/runInfo';

/**
 * Lap Race. The track is paved with the days: one lit tile per day, round the whole lap, brightness by how busy the day was and colour by
 * its main kind. Each of the most used models (up to six) is a small racing car in its own colour. The cars start together from the grid,
 * then drive as the days pass in order, so they overtake where the usage did. After the race they keep circling slowly.
 */

const TAU = Math.PI * 2;
/** The start and finish line, at the top of the picture. */
const START = -Math.PI / 2;
/** Half the track's width, and the kerb beyond it, in the track's own units (the unit circle). */
const HALF_TRACK = 0.05;
const KERB = 0.024;
/** Where a car is on the track: lanes across it, so cars that share a lap do not stack. */
const LANES = [0, -0.55, 0.55, -0.28, 0.28, 0];
/** Laps a car drives per second once the race is over: slow enough to read, fast enough to show it is alive. */
const CRAWL = 0.018;
const MAX_RACERS = 6;

/** The bends. A closed loop round the unit circle, pushed in and out by waves and one hairpin, so it has straights, an S and a tight turn. */
const HAIRPIN = -2.4;
export function bend(theta: number): number {
  let d = theta - HAIRPIN;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return (
    1 + 0.1 * Math.sin(3 * theta + 0.6) + 0.06 * Math.cos(5 * theta + 1.1) + 0.05 * Math.sin(2 * theta + 0.3) - 0.2 * Math.exp(-(d * d) / (2 * 0.1 * 0.1))
  );
}
/** Nearer the viewer (the bottom of the picture) the track is wider: a tilted camera. */
export function nearness(theta: number): number {
  return 1 + 0.14 * Math.sin(theta);
}
/** The largest the track can reach from the centre, found once from the bends above. */
const REACH = (() => {
  let most = 0;
  for (let i = 0; i < 720; i++) most = Math.max(most, Math.abs(bend((i / 720) * TAU) - 1));
  return (1 + most + HALF_TRACK + KERB) * 1.14;
})();

export interface RaceGeo {
  w: number;
  h: number;
  /** Centre of the track, in stage pixels. */
  cx: number;
  cy: number;
  /** Track radius in pixels across and down (down is squashed by the tilt). */
  rx: number;
  ry: number;
  tilt: number;
  /** Size of drawn things (cars, trees, stands) relative to a desktop stage. */
  sc: number;
  /** The leaderboard sits in its own panel beside the track (desktop) or below it (phone). It never covers the track. */
  side: boolean;
  /** Where the standings panel is, or null for the picker's preview, which has none. */
  board: Board | null;
  /** Top of the grass: the sky is above it. */
  horizon: number;
  /** The width the track may use; the scoreboard panel sits over the rest on the desktop. */
  areaW: number;
  areaH: number;
}

/** The stage's height for a width: 320 to 520 on the Mac, up to 1.3 times the width on a phone, and 64 for the picker's preview. */
export function raceHeight(w: number, phone: boolean, preview: boolean): number {
  if (preview) return 64;
  if (phone) return Math.round(Math.max(300, w * 1.3));
  return Math.round(Math.min(520, Math.max(320, w * 0.42)));
}

/** The standings panel: a box beside the track on a desktop, and a strip under it on a phone. */
export interface Board {
  x: number;
  y: number;
  w: number;
  h: number;
  rowH: number;
  fs: number;
}

/** Where the standings panel sits for `rows` racers. The track is laid out in the room it leaves, so the panel never covers it. */
export function boardBox(w: number, h: number, phone: boolean, rows: number): Board {
  const rowH = phone ? 20 : 22;
  const fs = phone ? 13 : 14;
  const ph = 34 + rows * rowH + 30;
  if (phone) return { x: 12, y: h - ph - 10, w: w - 24, h: ph, rowH, fs };
  const pw = Math.min(250, Math.max(190, w * 0.28));
  return { x: w - pw - 12, y: 12, w: pw, h: ph, rowH, fs };
}

export function raceGeo(w: number, h: number, phone: boolean, preview: boolean, rows = MAX_RACERS): RaceGeo {
  const side = !phone && !preview;
  const tilt = preview ? 0.55 : phone ? 0.6 : 0.5;
  const board = preview ? null : boardBox(w, h, phone, rows);
  const areaW = board && side ? board.x - 16 : w;
  const areaH = board && phone ? board.y - 10 : h;
  const pad = preview ? 3 : phone ? 10 : 18;
  const rx = Math.max(8, Math.min((areaW / 2 - pad) / REACH, (areaH / 2 - pad) / (REACH * tilt)));
  const ry = rx * tilt;
  const cx = areaW / 2;
  const cy = areaH / 2;
  const sc = preview ? 0.5 : phone ? 0.75 : 1;
  const edgeY = cy - ry * (bend(START) + HALF_TRACK + KERB) * nearness(START);
  const horizon = Math.max(0, edgeY - (preview ? 4 : 96 * sc));
  return { w, h, cx, cy, rx, ry, tilt, sc, side, board, horizon, areaW, areaH };
}

/** A point on the track: `u` is across it, in unit-circle units (0 is the racing line). */
function at(g: RaceGeo, theta: number, u: number): { x: number; y: number } {
  const r = (bend(theta) + u) * nearness(theta);
  return { x: g.cx + g.rx * r * Math.cos(theta), y: g.cy + g.ry * r * Math.sin(theta) };
}

/** The four corners of one day's tile on the track, in stage pixels. */
export function raceDayCorners(g: RaceGeo, days: number, day: number): Array<{ x: number; y: number }> {
  const step = TAU / days;
  const a = START + day * step + step * 0.06;
  const b = START + (day + 1) * step - step * 0.06;
  return [at(g, a, -HALF_TRACK - KERB), at(g, a, HALF_TRACK + KERB), at(g, b, HALF_TRACK + KERB), at(g, b, -HALF_TRACK - KERB)];
}

/** Which day's tile is under a point, or null when the point is off the track surface (kerbs and grass count as off). */
export function raceDayAt(g: RaceGeo, days: number, x: number, y: number): number | null {
  const sx = (x - g.cx) / g.rx;
  const sy = (y - g.cy) / g.ry;
  const theta = Math.atan2(sy, sx);
  const rho = Math.hypot(sx, sy) / nearness(theta);
  const r = bend(theta);
  if (rho < r - HALF_TRACK || rho > r + HALF_TRACK) return null;
  let f = (theta - START) % TAU;
  if (f < 0) f += TAU;
  return Math.min(days - 1, Math.floor((f / TAU) * days));
}

/** The main kind of a day's tokens: the kind with the most, or chat when nothing was counted by kind. */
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

/** Brightness of each busy day: 1 to 4 by quarters of the active days, so one huge day does not flatten the rest. */
function strengths(days: UsageDay[]): Uint8Array {
  const active = days.map((d) => d.tokens).filter((v) => v > 0).sort((a, b) => a - b);
  const q = (k: number) => active[Math.floor((active.length - 1) * k)] ?? 0;
  const bounds = [q(0.25), q(0.5), q(0.75)];
  const out = new Uint8Array(days.length);
  days.forEach((d, i) => {
    out[i] = d.tokens > 0 ? 1 + bounds.filter((b) => d.tokens > b).length : 0;
  });
  return out;
}

/**
 * The names the cars and standings show. The part every racer shares (a vendor's prefix such as `nemotron-`) is cut, so the parts that
 * tell models apart are what is left. Left as it is when that would leave a name too short to read.
 */
export function distinguishingNames(names: string[]): string[] {
  if (names.length < 2) return names;
  let shared = names[0]!;
  for (const n of names) {
    let i = 0;
    while (i < shared.length && i < n.length && shared[i] === n[i]) i++;
    shared = shared.slice(0, i);
  }
  const cut = Math.max(shared.lastIndexOf('-'), shared.lastIndexOf('_'), shared.lastIndexOf('.'), shared.lastIndexOf('/'), shared.lastIndexOf(' ')) + 1;
  const stripped = names.map((n) => n.slice(cut));
  return stripped.every((n) => n.length >= 2) ? stripped : names;
}

/** `text` shortened to `room` pixels, keeping its start and its end (the end is often the part that tells two names apart). */
export function fitMiddle(ctx: CanvasRenderingContext2D, text: string, room: number): string {
  if (ctx.measureText(text).width <= room) return text;
  for (let n = text.length - 1; n >= 3; n--) {
    const head = Math.ceil(n / 2);
    const tail = n - head;
    const cand = `${text.slice(0, head)}…${tail > 0 ? text.slice(text.length - tail) : ''}`;
    if (ctx.measureText(cand).width <= room) return cand;
  }
  return '…';
}

interface Prepared {
  kinds: UsageKind[];
  /** Display name of each racer, by its place in the top few models (`mi`). */
  labels: string[];
  strength: Uint8Array;
  /** Running tokens per racer, one entry per day. */
  cum: Float64Array[];
  racers: UsageReport['models'];
  leader: number;
  total: number;
  shares: number[];
}

function prepare(report: UsageReport): Prepared {
  const racers = report.models.slice(0, MAX_RACERS);
  const cum = racers.map((m) => {
    let run = 0;
    return Float64Array.from(report.days.map((d) => (run += d.byModel[m.model] ?? 0)));
  });
  const leader = Math.max(1, ...racers.map((m) => m.tokens));
  return {
    labels: distinguishingNames(racers.map((m) => shortModel(m.model))),
    kinds: report.days.map(mainKind),
    strength: strengths(report.days),
    cum,
    racers,
    leader,
    total: report.totals.tokens,
    shares: shareRound(report.models.map((m) => m.tokens)),
  };
}

/** Tokens a racer has run by day `k` (fractional), as a fraction of the leader's total: how far round the lap it is. */
function lapAt(series: Float64Array, k: number, leader: number): number {
  const n = series.length;
  const i = Math.floor(k);
  const f = k - i;
  const a = series[Math.max(0, Math.min(n - 1, i))] ?? 0;
  const b = series[Math.max(0, Math.min(n - 1, i + 1))] ?? a;
  return (a + (b - a) * f) / leader;
}

/** A racing car from above, nose to the right, lit from the top left. `len` is its length in px. */
function car(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, len: number, colour: string, dark: boolean) {
  const wd = len * 0.46;
  glow(ctx, x, y, len * 0.9, colour, dark ? 0.32 : 0.18);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  // Shadow on the tarmac, down and to the right.
  ctx.fillStyle = 'rgba(4,5,12,0.38)';
  ctx.beginPath();
  ctx.ellipse(len * 0.04, wd * 0.22, len * 0.52, wd * 0.5, 0, 0, TAU);
  ctx.fill();
  // Wheels.
  ctx.fillStyle = dark ? '#0c0d12' : '#20232c';
  for (const sx of [-0.3, 0.26]) {
    for (const sy of [-1, 1]) {
      ctx.beginPath();
      ctx.roundRect(len * sx - len * 0.09, sy * wd * 0.5 - (sy < 0 ? wd * 0.14 : 0), len * 0.18, wd * 0.14, 1);
      ctx.fill();
    }
  }
  // Body, lit from the top.
  const g = ctx.createLinearGradient(0, -wd / 2, 0, wd / 2);
  g.addColorStop(0, shade(colour, 0.42));
  g.addColorStop(0.4, colour);
  g.addColorStop(1, shade(colour, -0.42));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(-len * 0.44, -wd * 0.36, len * 0.88, wd * 0.72, wd * 0.28);
  ctx.fill();
  // Rear and front wings.
  ctx.fillStyle = shade(colour, -0.55);
  ctx.fillRect(-len * 0.5, -wd * 0.5, len * 0.1, wd);
  ctx.fillRect(len * 0.4, -wd * 0.44, len * 0.1, wd * 0.88);
  // Cockpit and a white stripe on the nose.
  ctx.fillStyle = dark ? '#0b0f1c' : '#1a1d28';
  ctx.beginPath();
  ctx.ellipse(-len * 0.06, 0, len * 0.14, wd * 0.2, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(len * 0.12, -wd * 0.06, len * 0.26, wd * 0.12);
  // Headlights.
  ctx.fillStyle = '#fffbe6';
  ctx.fillRect(len * 0.44, -wd * 0.3, 1.5, 2.5);
  ctx.fillRect(len * 0.44, wd * 0.12, 1.5, 2.5);
  ctx.restore();
}

/** The grandstand on the far side of the track: tiers of seats and a crowd that flickers, one light at a time. */
function grandstand(ctx: CanvasRenderingContext2D, g: RaceGeo, dark: boolean, t: number) {
  const edgeY = g.cy - g.ry * (bend(START) + HALF_TRACK + KERB);
  const bottom = edgeY - 8 * g.sc;
  const top = Math.max(4, bottom - 84 * g.sc);
  const height = bottom - top;
  if (height < 14) return;
  const width = Math.min(g.rx * 1.6, g.areaW * 0.72);
  const left = g.cx - width / 2;
  const tiers = 5;
  const tierH = height / (tiers + 0.6);
  const seats = dark ? ['#2a3252', '#323b62', '#3a4470', '#444f7f'] : ['#b8c0d4', '#c6cdde', '#d3d9e7', '#dfe4ef'];
  // The roof, a thin band over the top tier.
  ctx.fillStyle = dark ? '#3b4670' : '#8c96b0';
  ctx.fillRect(left - 4 * g.sc, top - 4 * g.sc, width + 8 * g.sc, 5 * g.sc);
  for (let i = 0; i < tiers; i++) {
    const y0 = top + i * tierH;
    const inset = (tiers - 1 - i) * 2 * g.sc;
    ctx.fillStyle = seats[i] ?? seats[0]!;
    ctx.fillRect(left + inset, y0, width - inset * 2, tierH);
  }
  // The crowd: a dot per seat, each with its own slow flicker.
  const palette = ['#ff6b6b', '#ffd166', '#6ec6ff', '#ffffff', '#8fd16a', '#c49bff', '#ff9e54', '#3fd0b8'];
  const gap = 6 * g.sc;
  const r = 1.7 * g.sc;
  for (let i = 0; i < tiers; i++) {
    const y = top + i * tierH + tierH * 0.45;
    const inset = (tiers - 1 - i) * 2 * g.sc;
    const cols = Math.floor((width - inset * 2 - gap) / gap);
    for (let c = 0; c < cols; c++) {
      const x = left + inset + gap / 2 + c * gap;
      const seed = i * 97 + c * 13;
      ctx.globalAlpha = 0.32 + 0.62 * (0.5 + 0.5 * Math.sin(t * (1.1 + noise(seed) * 1.4) + seed));
      ctx.fillStyle = palette[Math.floor(noise(seed + 3) * palette.length)] ?? '#ffffff';
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  ctx.globalAlpha = 1;
}

function drawTree(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, dark: boolean, seed: number) {
  const green = dark ? (noise(seed) > 0.5 ? '#2f8a47' : '#3a9a52') : noise(seed) > 0.5 ? '#4fa35a' : '#5cb568';
  shadow(ctx, x + 7 * s, y + 3 * s, 13 * s, 0.5, 5 * s);
  ctx.fillStyle = dark ? '#3b2a20' : '#6b4a2e';
  ctx.fillRect(x - 1.5 * s, y - 6 * s, 3 * s, 9 * s);
  ball(ctx, x, y - 14 * s, 10 * s, green);
}

function drawScene(ctx: CanvasRenderingContext2D, g: RaceGeo, dark: boolean, t: number, phone: boolean, preview: boolean) {
  const { w, h, horizon } = g;
  // The sky above the grass.
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(1, horizon));
  sky.addColorStop(0, dark ? '#070a16' : '#8ccaf5');
  sky.addColorStop(1, dark ? '#1b2650' : '#e7f5ff');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, Math.max(1, horizon));
  // The grass, with mowing stripes that run towards the viewer.
  const grass = ctx.createLinearGradient(0, horizon, 0, h);
  grass.addColorStop(0, dark ? '#24553a' : '#86c96f');
  grass.addColorStop(1, dark ? '#143421' : '#4f9b46');
  ctx.fillStyle = grass;
  ctx.fillRect(0, horizon, w, h - horizon);
  if (!preview) {
    const stripe = Math.max(26, 46 * g.sc);
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.035)' : 'rgba(255,255,255,0.12)';
    for (let x = -stripe * 2; x < w + stripe; x += stripe * 2) {
      ctx.beginPath();
      ctx.moveTo(x, h);
      ctx.lineTo(x + stripe, h);
      ctx.lineTo(x + stripe * 0.55 + g.w * 0.06, horizon);
      ctx.lineTo(x - stripe * 0.45 + g.w * 0.06, horizon);
      ctx.closePath();
      ctx.fill();
    }
  }
  // The sun in the light; floodlights on their towers in the dark.
  if (dark) {
    const poles = phone ? [w * 0.06, w * 0.94] : [g.areaW * 0.05, g.areaW * 0.95];
    for (const x of poles) {
      const top = Math.max(4, horizon * 0.35);
      ctx.strokeStyle = '#4a5275';
      ctx.lineWidth = 3 * g.sc;
      ctx.beginPath();
      ctx.moveTo(x, h * 0.98);
      ctx.lineTo(x, top);
      ctx.stroke();
      ctx.fillStyle = '#c8cfe6';
      ctx.fillRect(x - 9 * g.sc, top - 5 * g.sc, 18 * g.sc, 6 * g.sc);
      if (!preview) glow(ctx, x, top, 70 * g.sc, '#fff1b8', 0.7);
    }
    glow(ctx, g.cx, g.cy, g.rx * 1.25, '#fff4cf', 0.09, g.ry * 1.25);
  } else if (!preview) {
    // Top left, clear of the standings, which sit top right on the desktop.
    const sunX = phone ? w * 0.86 : w * 0.07;
    const sunY = Math.max(30 * g.sc, horizon * 0.5);
    glow(ctx, sunX, sunY, 120 * g.sc, '#fff6cf', 0.9);
    ball(ctx, sunX, sunY, 14 * g.sc, '#ffd45e');
  }
  if (preview) return;
  grandstand(ctx, g, dark, t);
  // Trees: a ring of them outside the kerb and a few in the infield, each with its shadow.
  const outside = phone ? 9 : 16;
  for (let k = 0; k < outside; k++) {
    const theta = (k / outside) * TAU + 0.12 * noise(k);
    if (Math.sin(theta) < -0.35) continue; // the far side is the grandstand's
    const radius = 1.42 + 0.12 * noise(k + 40);
    const p = at(g, theta, radius - bend(theta));
    if (p.x < 4 || p.x > g.areaW - 4 || p.y > h - 8) continue;
    drawTree(ctx, p.x, p.y, g.sc, dark, k);
  }
  for (let k = 0; k < (phone ? 3 : 6); k++) {
    const theta = (k / 6) * TAU + 0.5;
    const p = at(g, theta, 0.52 - bend(theta));
    drawTree(ctx, p.x, p.y, g.sc * 0.8, dark, k + 90);
  }
}

/** The track's outline (both edges of the kerb) as a closed path. */
function ringPath(ctx: CanvasRenderingContext2D, g: RaceGeo) {
  ctx.beginPath();
  for (let i = 0; i <= 240; i++) {
    const q = at(g, START + (i / 240) * TAU, HALF_TRACK + KERB);
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  }
  for (let i = 240; i >= 0; i--) {
    const q = at(g, START + (i / 240) * TAU, -HALF_TRACK - KERB);
    ctx.lineTo(q.x, q.y);
  }
  ctx.closePath();
}

function drawTrack(ctx: CanvasRenderingContext2D, g: RaceGeo, days: UsageDay[], prep: Prepared, dark: boolean, picked: number | null, ink: Ink) {
  const n = days.length;
  const step = TAU / n;
  const tarmac = dark ? '#2a2e3b' : '#5b606d';
  // The kerb casts a shadow down and to the right: the track sits on the grass.
  ctx.save();
  ctx.translate(g.sc * 4, g.sc * 9);
  ringPath(ctx, g);
  ctx.fillStyle = dark ? 'rgba(3,12,6,0.55)' : 'rgba(20,50,20,0.28)';
  ctx.fill();
  ctx.restore();
  // The tarmac under everything.
  ringPath(ctx, g);
  ctx.fillStyle = tarmac;
  ctx.fill();
  // Kerbs in two colours, alternating every few degrees on both edges.
  const kerbSteps = 240;
  for (let j = 0; j < kerbSteps; j++) {
    const a = START + (j / kerbSteps) * TAU;
    const b = START + ((j + 1) / kerbSteps) * TAU;
    ctx.fillStyle = j % 2 === 0 ? (dark ? '#e5484d' : '#d33b3f') : dark ? '#f4f5f8' : '#ffffff';
    for (const [u0, u1] of [
      [HALF_TRACK, HALF_TRACK + KERB],
      [-HALF_TRACK - KERB, -HALF_TRACK],
    ] as const) {
      const p0 = at(g, a, u0);
      const p1 = at(g, a, u1);
      const p2 = at(g, b, u1);
      const p3 = at(g, b, u0);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }
  }
  // The pit lane: a lighter strip just inside the kerb, with its boxes.
  const pitA = START - 0.7;
  const pitB = START + 0.12;
  const pitIn = -HALF_TRACK - KERB - 0.034;
  const pitOut = -HALF_TRACK - KERB - 0.008;
  ctx.beginPath();
  for (let j = 0; j <= 60; j++) {
    const q = at(g, pitA + ((pitB - pitA) * j) / 60, pitIn);
    if (j === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  }
  for (let j = 60; j >= 0; j--) {
    const q = at(g, pitA + ((pitB - pitA) * j) / 60, pitOut);
    ctx.lineTo(q.x, q.y);
  }
  ctx.closePath();
  ctx.fillStyle = dark ? '#3c4456' : '#9aa0b0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 1.2;
  for (let k = 0; k < 12; k++) {
    const th = pitA + ((k + 0.5) * (pitB - pitA)) / 12;
    const q1 = at(g, th, pitIn);
    const q2 = at(g, th, pitOut);
    ctx.beginPath();
    ctx.moveTo(q1.x, q1.y);
    ctx.lineTo(q2.x, q2.y);
    ctx.stroke();
  }
  // The paving: one tile per day, round the lap. Empty days are faint tarmac; busy ones are lit in their kind's colour.
  for (let i = 0; i < n; i++) {
    const tokens = days[i]!.tokens;
    const s = prep.strength[i] ?? 0;
    const a = START + i * step + step * 0.06;
    const b = START + (i + 1) * step - step * 0.06;
    const p0 = at(g, a, -HALF_TRACK);
    const p1 = at(g, a, HALF_TRACK);
    const p2 = at(g, b, HALF_TRACK);
    const p3 = at(g, b, -HALF_TRACK);
    // Subdivided along the curve, so a tile bends with the track at every range (never one straight chord).
    const sub = Math.max(2, Math.ceil(600 / n));
    ctx.beginPath();
    for (let j = 0; j <= sub; j++) {
      const q = at(g, a + ((b - a) * j) / sub, -HALF_TRACK);
      if (j === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    }
    for (let j = sub; j >= 0; j--) {
      const q = at(g, a + ((b - a) * j) / sub, HALF_TRACK);
      ctx.lineTo(q.x, q.y);
    }
    ctx.closePath();
    if (tokens <= 0) {
      ctx.fillStyle = dark ? 'rgba(160,170,200,0.10)' : 'rgba(255,255,255,0.10)';
    } else {
      const base = kindHue(prep.kinds[i] ?? 'chat', dark);
      ctx.fillStyle = shade(base, (s - 2.5) * 0.16, 0.45 + s * 0.16);
    }
    ctx.fill();
    if (dark && s >= 3 && tokens > 0) {
      const mx = (p0.x + p1.x + p2.x + p3.x) / 4;
      const my = (p0.y + p1.y + p2.y + p3.y) / 4;
      glow(ctx, mx, my, 9 * g.sc, kindHue(prep.kinds[i] ?? 'chat', dark), s === 4 ? 0.5 : 0.28);
    }
  }
  // The start and finish: a chequered band across the track.
  const sq = (HALF_TRACK * 2) / 4;
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 2; r++) {
      const a = START - 0.012 + r * 0.012;
      const b = a + 0.012;
      const u0 = -HALF_TRACK + c * sq;
      const u1 = u0 + sq;
      ctx.fillStyle = (c + r) % 2 === 0 ? '#ffffff' : '#101218';
      const p0 = at(g, a, u0);
      const p1 = at(g, a, u1);
      const p2 = at(g, b, u1);
      const p3 = at(g, b, u0);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }
  }
  // The picked day: its tile outlined.
  if (picked !== null && picked >= 0 && picked < n) {
    const [q0, q1, q2, q3] = raceDayCorners(g, n, picked);
    ctx.strokeStyle = ink.text;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(q0!.x, q0!.y);
    ctx.lineTo(q1!.x, q1!.y);
    ctx.lineTo(q2!.x, q2!.y);
    ctx.lineTo(q3!.x, q3!.y);
    ctx.closePath();
    ctx.stroke();
  }
}

function RaceStage({ report, dark, reduced, phone, preview, picked, onPick, replayToken }: StageProps) {
  const prep = useMemo(() => prepare(report), [report]);
  const days = report.days;
  const enterMs = Math.round(Math.min(6000, Math.max(2500, days.length * 30)));
  const enterSec = enterMs / 1000;

  const heightFor = useCallback((w: number) => raceHeight(w, phone, Boolean(preview)), [phone, preview]);

  const draw = useCallback(
    (f: Frame) => {
      const { ctx, w, h, p, t, dark: isDark, phone: isPhone, preview: isPreview } = f;
      const ink = inkFor(isDark);
      const g = raceGeo(w, h, isPhone, isPreview, prep.racers.length);
      drawScene(ctx, g, isDark, t, isPhone, isPreview);
      const n = days.length;
      drawTrack(ctx, g, days, prep, isDark, isPreview ? null : picked, ink);

      // The cars. Each starts behind the line in its lane, then drives its share of the lap as the days pass.
      const k = p * Math.max(0, n - 1);
      const eased = easeOut(Math.min(1, p / 0.18));
      const loop = p >= 1 ? Math.max(0, t - enterSec) * CRAWL : 0;
      const racers = prep.racers.map((m, mi) => {
        const grid = -0.012 * (mi + 1);
        const race = lapAt(prep.cum[mi]!, k, prep.leader);
        const pos = grid + (race - grid) * eased + loop;
        return { mi, m, pos };
      });
      const order = [...racers].sort((a, b) => a.pos - b.pos);
      const carLen = isPreview ? 16 : isPhone ? 30 : 44;
      for (const r of order) {
        const theta = START + r.pos * TAU;
        const lane = (LANES[r.mi] ?? 0) * HALF_TRACK;
        const c = at(g, theta, lane);
        const ahead = at(g, theta + 0.01, lane);
        const angle = Math.atan2(ahead.y - c.y, ahead.x - c.x);
        const colour = modelHue(r.mi, isDark);
        // Exhaust and dust: puffs that come out of the back and drift away.
        if (!isPreview) {
          for (let j = 0; j < 4; j++) {
            const age = (t * 0.9 + j / 4 + r.mi * 0.17) % 1;
            const bx = c.x - Math.cos(angle) * carLen * (0.5 + age * 0.9);
            const by = c.y - Math.sin(angle) * carLen * (0.5 + age * 0.9);
            glow(ctx, bx, by, 4 + age * 12 * g.sc, isDark ? '#d6dbe8' : '#8c93a2', (1 - age) * (isDark ? 0.32 : 0.28));
          }
          if (p < 0.25) {
            const dust = Math.max(0, 1 - p / 0.25);
            glow(ctx, c.x, c.y, carLen * 1.1, isDark ? '#c9a977' : '#a9895b', 0.22 * dust);
          }
        }
        car(ctx, c.x, c.y, angle, carLen, colour, isDark);
        if (!isPreview) {
          // The car's number, on a small tag above it.
          const label = String(r.mi + 1);
          ctx.font = `600 ${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const tw = ctx.measureText(label).width + 10;
          const ty = c.y - carLen * 0.62 - 12;
          ctx.fillStyle = ink.panel;
          ctx.strokeStyle = colour;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.roundRect(c.x - tw / 2, ty - 9, tw, 18, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = ink.text;
          ctx.fillText(label, c.x, ty + 0.5);
          ctx.textAlign = 'left';
        }
      }

      if (isPreview) return;
      // The day under the pointer, if any, is named on the track. Written after the standings, so they never cover it.
      const namePicked = () => {
        if (picked === null || picked < 0 || picked >= n) return;
        const mid = START + (picked + 0.5) * (TAU / n);
        const at0 = at(g, mid, HALF_TRACK + KERB);
        const d = days[picked]!;
        dayLabel(ctx, `${d.day}: ${formatInt(d.tokens)} tokens${estMark([d])}`, at0.x, at0.y - 4, w, ink);
      };
      // The standings: their own panel, beside the track or under it, so they never cover a tile or a car.
      const b = g.board;
      if (!b) return namePicked();
      const ranked = [...racers].sort((a, b2) => b2.pos - a.pos).slice(0, MAX_RACERS);
      ctx.fillStyle = 'rgba(6,8,16,0.92)';
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(b.x, b.y, b.w, b.h, 8);
      ctx.fill();
      ctx.stroke();
      ctx.font = `600 ${b.fs}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#b4bdd2';
      const heading = ctx.measureText('Standings: share of tokens').width <= b.w - 24 ? 'Standings: share of tokens' : 'Standings';
      ctx.fillText(heading, b.x + 12, b.y + 17);
      ctx.font = `${b.fs}px Inter, system-ui, sans-serif`;
      const shareWidth = ctx.measureText('100%').width;
      ranked.forEach((r, rank) => {
        const y = b.y + 34 + rank * b.rowH + b.rowH / 2;
        ctx.fillStyle = modelHue(r.mi, isDark);
        ctx.fillRect(b.x + 12, y - 5, 10, 10);
        ctx.fillStyle = '#f2f5fb';
        ctx.textAlign = 'left';
        // The name that tells this model apart, kept whole where it fits and shortened from the middle where it does not.
        const room = b.w - 28 - 12 - shareWidth - 10;
        const name = fitMiddle(ctx, `${rank + 1}. ${prep.labels[r.mi] ?? ''}`, room);
        ctx.fillText(name, b.x + 28, y);
        ctx.textAlign = 'right';
        ctx.fillText(`${prep.shares[r.mi] ?? 0}%`, b.x + b.w - 12, y);
      });
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f2f5fb';
      ctx.fillText(`${formatShort(prep.total)} tokens${estMark(days)}`, b.x + 12, b.y + b.h - 15);
      namePicked();
    },
    // The painting reads the report, the picked day and the layout, and nothing else.
    [days, prep, picked, enterSec],
  );

  const { ref, size } = useStage({ aspect: 2, heightFor, enterMs, idle: true, reduced, replayToken, dark, phone, preview: Boolean(preview), draw });

  const pointAt = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { w, h } = size.current;
    if (w <= 0 || days.length === 0) return;
    const g = raceGeo(w, h, phone, Boolean(preview), prep.racers.length);
    const day = raceDayAt(g, days.length, x, y);
    onPick(day);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Lap race: each busiest model is a car, and the days are the tiles of the track. Each car drives its share of the lap as the days pass. The standings and totals are written beside it, and the table has every figure."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerMove={pointAt}
      onPointerLeave={() => onPick(null)}
      onPointerDown={pointAt}
    />
  );
}

export const lapRace: AnalyticsTheme = {
  id: 'race',
  name: 'Lap Race',
  blurb: 'Models race round the track by their tokens',
  Stage: RaceStage,
  chart: { barRadius: 2, barEase: 'cubic-bezier(0.22, 1, 0.36, 1)', lineDash: [], lineGlow: false },
};
