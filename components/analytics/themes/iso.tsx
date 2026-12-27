'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout, type GridCell } from '../grid';
import { inkFor, kindHue } from '../palette';
import { USAGE_KINDS } from '@/lib/analytics/types';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';
import { nearestCell, gridBox } from './geometry';

/** Isometric Skyline: a city with one building a day. Height is the day's use; lit windows are its replies. */

const ASPECT = 1.9;

interface Projected { x: number; y: number; hw: number; hh: number }

function project(box: { x0: number; y0: number; pitch: number; firstCol: number }, c: Pick<GridCell, 'col' | 'row'>): Projected {
  const hw = box.pitch * 0.62;
  const hh = hw * 0.5;
  // The floor is a diamond grid: columns run one way, weekdays the other.
  const x = box.x0 + (c.col - box.firstCol - c.row * 0.5) * hw * 1.15 + hw * 3.5;
  const y = box.y0 + (c.row + (c.col - box.firstCol) * 0.5) * hh * 1.15 + hh * 2;
  return { x, y, hw, hh };
}

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const adj = (v: number) => Math.max(0, Math.min(255, Math.round(v * amount)));
  return `rgb(${adj((n >> 16) & 255)},${adj((n >> 8) & 255)},${adj(n & 255)})`;
}

function IsoStage({ report, dark, reduced, phone, picked, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  const kinds = useMemo(() => USAGE_KINDS.filter((k) => report.days.some((d) => (d.byKind[k] ?? 0) > 0)), [report.days]);

  const draw = useCallback(
    ({ ctx, w, h, p, t, dark: isDark, phone: isPhone }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean }) => {
      const ink = inkFor(isDark);
      const box = gridBox(layout, w, h, isPhone);
      const hw = box.pitch * 0.62;
      const maxH = hw * 9;
      // Back to front: the cell with the larger column and weekday is nearer the viewer.
      const cells = layout.cells.filter((c) => c.col >= box.firstCol && c.col <= box.lastCol).sort((a, b) => a.col + a.row - (b.col + b.row));
      // Floor: the empty ground under the city.
      for (const c of cells) {
        const q = project(box, c);
        ctx.fillStyle = ink.empty;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - q.hh);
        ctx.lineTo(q.x + q.hw, q.y);
        ctx.lineTo(q.x, q.y + q.hh);
        ctx.lineTo(q.x - q.hw, q.y);
        ctx.fill();
      }
      const visibleCols = box.lastCol - box.firstCol + 1;
      for (const c of cells) {
        if (c.tokens <= 0) continue;
        const q = project(box, c);
        // Columns rise from left to right during the enter animation.
        const colFrac = (c.col - box.firstCol) / Math.max(1, visibleCols);
        const grow = Math.max(0, Math.min(1, (p * 1.4 - colFrac * 0.4) / 0.4));
        const H = (0.08 + 0.92 * c.level) * maxH * grow;
        const day = report.days[c.index]!;
        const base = kinds.length ? kindHue(kinds[0]!, isDark) : ink.accent;
        const topCol = kindHue(dominantKind(day, kinds) ?? 'chat', isDark);
        // Front faces, stacked by kind from the bottom.
        let from = 0;
        for (const k of kinds) {
          const share = (day.byKind[k] ?? 0) / day.tokens;
          const seg = H * share;
          if (seg <= 0) continue;
          const col = kindHue(k, isDark);
          drawFace(ctx, q, from, from + seg, 'left', shade(col, 0.72));
          drawFace(ctx, q, from, from + seg, 'right', col);
          from += seg;
        }
        // Top.
        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - q.hh - H);
        ctx.lineTo(q.x + q.hw, q.y - H);
        ctx.lineTo(q.x, q.y + q.hh - H);
        ctx.lineTo(q.x - q.hw, q.y - H);
        ctx.fill();
        // Lit windows for replies: more replies, more lights; they stay on at night only.
        if (H > hw * 1.5) {
          const lit = Math.min(4, 1 + Math.round(c.level * 4));
          ctx.fillStyle = isDark ? '#ffd58a' : '#b26b00';
          for (let i = 0; i < lit; i++) {
            const wx = q.x + q.hw * 0.5 * (i % 2 ? 0.8 : -0.8);
            const wy = q.y - H * 0.5 + (i - lit / 2) * hw * 0.28 + q.hh * 0.6;
            ctx.globalAlpha = isDark ? 0.9 : 0.35;
            ctx.fillRect(wx, wy, Math.max(1.5, hw * 0.12), Math.max(1.5, hw * 0.12));
          }
          ctx.globalAlpha = 1;
        }
      }
      // A slow drift of the whole city when still is off: the picture stays exact.
      void t;
      if (picked !== null) {
        const c = layout.cells.find((x) => x.index === picked);
        if (c && c.col >= box.firstCol && c.col <= box.lastCol) {
          const q = project(box, c);
          ctx.strokeStyle = ink.accent;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(q.x, q.y - q.hh);
          ctx.lineTo(q.x + q.hw, q.y);
          ctx.lineTo(q.x, q.y + q.hh);
          ctx.lineTo(q.x - q.hw, q.y);
          ctx.closePath();
          ctx.stroke();
        }
      }
    },
    [layout, report.days, kinds, picked],
  );

  const { ref, size } = useStage({ aspect: ASPECT, enterMs: phone ? 1800 : 2600, idle: false, reduced, replayToken, dark, phone, draw });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = size.current;
    const box = gridBox(layout, w, h, phone);
    // Nearest floor cell by its projected centre.
    let best: GridCell | null = null;
    let bestD = Infinity;
    for (const c of layout.cells) {
      if (c.col < box.firstCol || c.col > box.lastCol) continue;
      const q = project(box, c);
      const d = (q.x - (e.clientX - rect.left)) ** 2 + (q.y - (e.clientY - rect.top)) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD < (box.pitch * 1.2) ** 2) onPick(best.index);
    else if (tap) onPick(null);
    void nearestCell;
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

function dominantKind(day: { byKind: Partial<Record<string, number>> }, kinds: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const k of kinds) if ((day.byKind[k] ?? 0) > (best ? (day.byKind[best] ?? 0) : 0)) best = k;
  return best;
}

function drawFace(ctx: CanvasRenderingContext2D, q: Projected, from: number, to: number, side: 'left' | 'right', fill: string) {
  // The front faces of a block, between two heights above the floor.
  const sx = side === 'left' ? -q.hw : q.hw;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(q.x, q.y + q.hh - from);
  ctx.lineTo(q.x + sx, q.y - from);
  ctx.lineTo(q.x + sx, q.y - to);
  ctx.lineTo(q.x, q.y + q.hh - to);
  ctx.closePath();
  ctx.fill();
}

export const isoSkyline: AnalyticsTheme = {
  id: 'iso',
  name: 'Isometric Skyline',
  blurb: 'A city with one building a day, lit where you worked',
  Stage: IsoStage,
  chart: { barRadius: 0, barEase: 'cubic-bezier(0.22, 1, 0.36, 1)', lineDash: [6, 3], lineGlow: false },
};
