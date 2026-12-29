'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatInt } from '../grid';
import { estMark } from '../figures';
import { inkFor, kindHue } from '../palette';
import { seeded } from '../sample';
import { dayLabel } from './paint';
import { firstActiveScroll, projectDay, projectPoint, restScroll, smooth, terrainLayout, terrainMonthMarks, TERRAIN_COLS, type TerrainLayout } from './terrainLayout';
import type { TerrainHandle } from './terrain3d';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage, type Frame } from './useStage';

/**
 * Synthwave Terrain: a flight low over a landscape whose ridges are the days (columns are weekdays, rows are weeks). A dark surface
 * with a bright wireframe, a striped sun on the horizon and a starry sky. The entrance raises the land from flat, then the camera flies
 * forward through the year, turns and flies back over it.
 *
 * three.js loads only when this theme is shown and WebGL is there (`terrain3d.ts`). Without WebGL, in a picker preview, or if the GPU
 * drops the context, the same scene is drawn in 2D with the same heights, colours and sun.
 */

const FLIGHT_PERIOD = 70;

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/** How far the flight has gone, in rows, for a time in seconds: out and back, so the year comes round again. */
export function flightRows(rows: number, t: number, start = 0): number {
  const from = Math.min(Math.max(0, start), Math.max(0, rows - 4));
  const span = Math.max(0, rows - 4 - from);
  return from + (span * (1 - Math.cos((2 * Math.PI * t) / FLIGHT_PERIOD))) / 2;
}

/** The same flight, starting at the first week with use. */
export function flightScroll(layout: TerrainLayout, t: number): number {
  return flightRows(layout.rows, t, firstActiveScroll(layout));
}

function TerrainStage({ report, reduced, phone, preview, picked, onPick, replayToken }: StageProps) {
  // Dusk in both page themes: on a pale sunrise the ridges washed out and the days could not be read.
  const dark = true;
  const layout: TerrainLayout = useMemo(() => terrainLayout(report.days), [report.days]);
  const [mode, setMode] = useState<'loading' | '3d' | 'fallback'>('loading');
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<TerrainHandle | null>(null);
  const scrollNow = useRef(0);

  const heightFor = useCallback(
    (w: number) => (preview ? 64 : phone ? Math.max(300, Math.min(460, w * 1.1)) : Math.max(330, Math.min(500, w * 0.42))),
    [phone, preview],
  );

  // The 2D drawing. It is the stage itself when there is no WebGL, and it sizes the stage in both modes.
  const draw = useCallback(
    (f: Frame) => {
      const { ctx, w, h, p, t, phone: isPhone, preview: isPreview } = f;
      const scroll = reduced ? restScroll(layout) : flightScroll(layout, t);
      scrollNow.current = scroll;
      drawScene2d(ctx, w, h, p, t, dark, isPhone, isPreview, layout, scroll, picked, report.days);
    },
    [layout, picked, reduced, report.days],
  );

  const { ref: canvasRef, size } = useStage({
    heightFor,
    aspect: 2.4,
    enterMs: 4200,
    idle: true,
    reduced: reduced || mode === '3d',
    replayToken,
    dark,
    phone,
    preview,
    draw,
  });

  // Mount the 3D scene for this theme only, and tear it down when the theme is left or the data changes.
  useEffect(() => {
    let cancelled = false;
    if (preview || !hasWebGL() || !host.current) {
      setMode('fallback');
      return;
    }
    const container = host.current;
    setMode('loading');
    import('./terrain3d')
      .then(({ mountTerrain }) => {
        if (cancelled) return;
        try {
          handle.current = mountTerrain(container, {
            layout,
            days: report.days,
            dark,
            reduced,
            phone,
            onLost: () => {
              handle.current?.dispose();
              handle.current = null;
              setMode('fallback');
            },
          });
          setMode('3d');
        } catch {
          setMode('fallback');
        }
      })
      .catch(() => {
        if (!cancelled) setMode('fallback');
      });
    return () => {
      cancelled = true;
      handle.current?.dispose();
      handle.current = null;
    };
  }, [layout, dark, reduced, phone, replayToken, preview, report.days]);

  // The marker post and its label follow the picked day in 3D.
  useEffect(() => {
    if (mode !== '3d' || !handle.current) return;
    const day = picked === null ? null : report.days[picked];
    handle.current.setPicked(picked, day ? `${day.day}: ${formatInt(day.tokens)} tokens${estMark([day])}` : '');
  }, [picked, mode, report.days]);

  const pointAt = (e: React.PointerEvent<HTMLElement>, tap: boolean) => {
    if (mode === '3d' && handle.current) {
      const index = handle.current.pick(e.clientX, e.clientY);
      if (index !== null) onPick(index);
      else if (tap) onPick(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = size.current;
    if (w <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    let best: number | null = null;
    let bestD = 18;
    report.days.forEach((_, i) => {
      const at = projectDay(layout, i, w, h, scrollNow.current);
      if (!at) return;
      const d = Math.hypot(at.x - x, at.y - y);
      if (d < bestD) {
        best = i;
        bestD = d;
      }
    });
    if (best !== null) onPick(best);
    else if (tap) onPick(null);
  };

  const label = 'Synthwave Terrain: a landscape whose ridges are the days, higher for more use. The figures are in the text and table.';
  return (
    <div
      className="relative w-full overflow-hidden rounded-md"
      role="img"
      aria-label={label}
      tabIndex={0}
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    >
      <canvas ref={canvasRef} aria-hidden="true" className={`block w-full ${mode === '3d' ? 'invisible' : ''}`} />
      <div ref={host} className="absolute inset-0" />
      {mode === 'loading' ? <span className="sr-only">Loading the 3D scene</span> : null}
      {mode === 'fallback' && !preview ? <span className="sr-only">Drawn in 2D: 3D is not available in this browser.</span> : null}
      <span className="sr-only">{picked === null ? '' : `Day ${report.days[picked]?.day ?? ''} picked`}</span>
    </div>
  );
}

/** The 2D version of the scene: a gradient sky with stars, a striped sun, and the ground drawn row by row from far to near. */
function drawScene2d(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  p: number,
  t: number,
  dark: boolean,
  phone: boolean,
  preview: boolean,
  layout: TerrainLayout,
  scroll: number,
  picked: number | null,
  days: StageProps['report']['days'],
) {
  const ink = inkFor(dark);
  const horizon = h * 0.4;
  // The land below the horizon is painted first, so the sun can sit over the horizon with its stripes as before.
  ctx.fillStyle = dark ? '#07030f' : '#e3c2d6';
  ctx.fillRect(0, horizon, w, h - horizon);
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, dark ? '#05020e' : '#f6d9e8');
  sky.addColorStop(0.7, dark ? '#1a0a33' : '#ffe7d6');
  sky.addColorStop(1, dark ? '#3a1452' : '#ffd6c4');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizon);

  if (dark && !preview) {
    const rand = seeded(17);
    for (let i = 0; i < (phone ? 90 : 150); i++) {
      const x = rand() * w;
      const y = rand() * horizon * 0.9;
      ctx.globalAlpha = (0.35 + 0.5 * rand()) * (0.8 + 0.2 * Math.sin(t * 1.3 + i));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, 1.2, 1.2);
    }
    ctx.globalAlpha = 1;
  }

  // The sun, half set behind the ridges, with bands cut from its lower half.
  const sunR = Math.min(w, h) * (preview ? 0.3 : 0.26);
  const sunX = w / 2;
  const sunY = horizon - sunR * 0.25;
  const glow = ctx.createRadialGradient(sunX, sunY, sunR * 0.8, sunX, sunY, sunR * 2.4);
  glow.addColorStop(0, dark ? 'rgba(255,140,110,0.45)' : 'rgba(255,190,150,0.45)');
  glow.addColorStop(1, 'rgba(255,140,110,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, horizon + sunR);
  ctx.save();
  ctx.beginPath();
  ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
  ctx.clip();
  const disc = ctx.createLinearGradient(0, sunY - sunR, 0, sunY + sunR);
  disc.addColorStop(0, dark ? '#fff3c2' : '#ffe7a3');
  disc.addColorStop(0.5, dark ? '#ffb36b' : '#ffb07a');
  disc.addColorStop(1, dark ? '#ff4f9a' : '#ff6f91');
  ctx.fillStyle = disc;
  ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);
  ctx.fillStyle = dark ? '#3a1452' : '#ffd6c4';
  let y = sunY + sunR * 0.1;
  let gap = sunR * 0.06;
  while (y < sunY + sunR) {
    ctx.fillRect(sunX - sunR, y, sunR * 2, gap);
    y += gap + sunR * 0.09;
    gap = Math.max(1.5, gap - sunR * 0.004);
  }
  ctx.restore();

  // Ground: every row of weeks, far to near, each a strip of seven ridges with a bright outline, and the column lines across them.
  const rise = smooth(p);
  const heightAt = (k: number) => (layout.level[k] ?? 0) * rise;
  const groundFill = dark ? '#07030f' : '#e3c2d6';
  const fadeFar = (depth: number) => Math.max(0, 1 - depth / (layout.rows + 4));
  const rowsDrawn: { row: number; pts: { x: number; y: number }[] }[] = [];
  for (let row = layout.rows - 1; row >= 0; row--) {
    const depth = 1.4 + row - scroll;
    if (depth < 0.8) continue;
    const pts: { x: number; y: number }[] = [];
    for (let j = 0; j <= TERRAIN_COLS; j++) {
      const k = row * TERRAIN_COLS + Math.min(TERRAIN_COLS - 1, j);
      const kLeft = row * TERRAIN_COLS + Math.max(0, j - 1);
      const hgt = j === 0 ? heightAt(k) : j === TERRAIN_COLS ? heightAt(kLeft) : (heightAt(kLeft) + heightAt(k)) / 2;
      pts.push(projectPoint(w, h, j - TERRAIN_COLS / 2, depth, hgt));
    }
    const base = pts.map((_, j) => projectPoint(w, h, j - TERRAIN_COLS / 2, depth, 0));
    const fade = fadeFar(depth);
    ctx.globalAlpha = 0.55 + 0.45 * fade;
    ctx.fillStyle = groundFill;
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    for (const q of pts) ctx.lineTo(q.x, q.y);
    for (let j = base.length - 1; j >= 0; j--) ctx.lineTo(base[j]!.x, base[j]!.y);
    ctx.closePath();
    ctx.fill();
    // Each used day is a solid block from the ground up to its ridge, in its kind's colour, with a bright edge along the top. Empty days
    // stay flat, with a faint outline, so the used ones are what the eye finds.
    for (let c = 0; c < TERRAIN_COLS; c++) {
      const k = row * TERRAIN_COLS + c;
      const hue = kindHue(layout.kind[k] ?? 'other', dark);
      const used = (layout.level[k] ?? 0) > 0;
      if (used) {
        ctx.globalAlpha = 0.6 + 0.4 * fade;
        ctx.fillStyle = hue;
        ctx.beginPath();
        ctx.moveTo(pts[c]!.x, pts[c]!.y);
        ctx.lineTo(pts[c + 1]!.x, pts[c + 1]!.y);
        ctx.lineTo(base[c + 1]!.x, base[c + 1]!.y);
        ctx.lineTo(base[c]!.x, base[c]!.y);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = used ? (dark ? '#ffffff' : '#2a0c2e') : hue;
      ctx.lineWidth = used ? Math.max(1.2, (phone ? 1.6 : 2.2) * (0.6 + 0.4 * fade)) : 0.8;
      ctx.globalAlpha = used ? 1 : 0.5;
      ctx.beginPath();
      ctx.moveTo(pts[c]!.x, pts[c]!.y);
      ctx.lineTo(pts[c + 1]!.x, pts[c + 1]!.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.globalAlpha = 1;
    rowsDrawn.push({ row, pts });
  }
  // Column lines across the rows, the wireframe.
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = dark ? 'rgba(255,127,176,0.4)' : 'rgba(107,31,87,0.42)';
  for (let j = 0; j <= TERRAIN_COLS; j++) {
    ctx.beginPath();
    rowsDrawn.forEach(({ pts }, i) => {
      const q = pts[j]!;
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.stroke();
  }
  // Haze at the horizon, so the far weeks fade into the sky.
  const haze = ctx.createLinearGradient(0, horizon - h * 0.04, 0, horizon + h * 0.12);
  haze.addColorStop(0, dark ? 'rgba(58,20,82,0.85)' : 'rgba(255,214,196,0.85)');
  haze.addColorStop(1, dark ? 'rgba(58,20,82,0)' : 'rgba(255,214,196,0)');
  ctx.fillStyle = haze;
  ctx.fillRect(0, horizon - h * 0.04, w, h * 0.16);

  if (!preview) {
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#f1f4ff';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    let lastY = Infinity;
    for (const mark of terrainMonthMarks(days, layout)) {
      const depth = 1.4 + mark.row - scroll;
      if (depth < 0.8) continue;
      const at = projectPoint(w, h, -TERRAIN_COLS / 2, depth, 0);
      if (at.y < horizon + 8 || at.y > h - 8) continue;
      if (lastY - at.y < 16) continue;
      ctx.fillText(mark.label, Math.max(28, at.x - 6), at.y);
      lastY = at.y;
    }
    ctx.textAlign = 'left';
  }

  if (picked !== null) {
    const k = layout.dayAt.indexOf(picked);
    if (k >= 0) {
      const col = k % TERRAIN_COLS;
      const row = Math.floor(k / TERRAIN_COLS);
      const depth = 1.4 + row - scroll;
      if (depth >= 0.8) {
        const top = projectPoint(w, h, col + 0.5 - TERRAIN_COLS / 2, depth, heightAt(k));
        const foot = projectPoint(w, h, col + 0.5 - TERRAIN_COLS / 2, depth, 0);
        ctx.strokeStyle = ink.accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(foot.x, foot.y);
        ctx.lineTo(top.x, top.y - 14);
        ctx.stroke();
        ctx.fillStyle = dark ? '#ffffff' : '#7a4a10';
        ctx.beginPath();
        ctx.arc(top.x, top.y - 14, 3.5, 0, Math.PI * 2);
        ctx.fill();
        const day = days[picked];
        if (day && !preview) dayLabel(ctx, `${day.day}: ${formatInt(day.tokens)} tokens${estMark([day])}`, top.x, top.y - 14, w, ink);
      }
    }
  }
}

export const synthwaveTerrain: AnalyticsTheme = {
  id: 'terrain',
  name: 'Synthwave Terrain',
  blurb: 'A flight over a 3D landscape of your days',
  Stage: TerrainStage,
  chart: { barRadius: 0, barEase: 'ease-out', lineDash: [], lineGlow: true },
};
