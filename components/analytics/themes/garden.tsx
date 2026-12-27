'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout } from '../grid';
import { inkFor, modelHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';
import { cellCentre, gridBox, nearestCell } from './geometry';

/** Pixel Garden: a plot for each day. A plant grows with its use, coloured by the model it used most; the seasons pass by month. */

const ASPECT = 2.4;

/** Background tint for each month: winter, spring, summer, autumn (Australian seasons would also work; the tint is only a hint). */
const SEASON = ['#8fb7ff', '#9be08a', '#ffd166', '#ff9e54'];

function seasonOf(day: string): number {
  const m = Number(day.slice(5, 7)) - 1;
  return Math.floor(((m + 11) % 12) / 3);
}

function GardenStage({ report, dark, reduced, phone, picked, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  const topModel = useMemo(
    () =>
      report.days.map((d) => {
        let best = -1;
        let bestT = 0;
        const names = report.models.map((m) => m.model);
        for (const [model, tokens] of Object.entries(d.byModel)) {
          if (tokens > bestT) {
            bestT = tokens;
            best = names.indexOf(model);
          }
        }
        return best < 0 ? 0 : best;
      }),
    [report],
  );

  const draw = useCallback(
    ({ ctx, w, h, p, t, dark: isDark, phone: isPhone }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean }) => {
      const ink = inkFor(isDark);
      const box = gridBox(layout, w, h, isPhone);
      const px = Math.max(1, Math.round(box.pitch / 9));
      // Seasons: a faint band behind each month's columns.
      for (const c of layout.cells) {
        if (c.col < box.firstCol || c.col > box.lastCol || c.row !== 0) continue;
        const { x } = cellCentre(box, c);
        ctx.globalAlpha = 0.07;
        ctx.fillStyle = SEASON[seasonOf(c.day)]!;
        ctx.fillRect(x - box.pitch / 2, box.y0 - 4, box.pitch, 7 * box.pitch + 8);
        ctx.globalAlpha = 1;
      }
      const sway = Math.sin(t * 1.4);
      for (const c of layout.cells) {
        if (c.col < box.firstCol || c.col > box.lastCol) continue;
        const { x, y } = cellCentre(box, c);
        const baseY = y + box.size / 2;
        // Bare plot.
        ctx.fillStyle = ink.empty;
        ctx.fillRect(x - box.size / 2, baseY - px, box.size, px);
        if (c.tokens <= 0) continue;
        const grow = Math.max(0, Math.min(1, (p * 1.3 - ((c.col - box.firstCol) / (box.lastCol - box.firstCol + 1)) * 0.3) / 0.7));
        const stemH = (0.15 + 0.85 * c.level) * box.size * 1.1 * grow;
        const lean = sway * px * 0.6 * (0.4 + c.level);
        const steps = Math.max(1, Math.round(stemH / px));
        ctx.fillStyle = modelHue(topModel[c.index]!, isDark);
        for (let i = 0; i < steps; i++) {
          const f = i / steps;
          ctx.fillRect(x + lean * f - px / 2, baseY - (i + 1) * px, px, px);
        }
        // Leaves on alternate steps; a flower head at the top for a busy day.
        ctx.fillStyle = isDark ? '#3fd0b8' : '#08796a';
        for (let i = 2; i < steps; i += 3) {
          const f = i / steps;
          const side = i % 2 ? 1 : -1;
          ctx.fillRect(x + lean * f + side * px, baseY - (i + 1) * px, px * 2, px);
        }
        if (grow > 0.9 && c.level > 0.5) {
          ctx.fillStyle = modelHue(topModel[c.index]!, isDark);
          ctx.beginPath();
          ctx.arc(x + lean, baseY - steps * px - px, px * 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      if (picked !== null) {
        const c = layout.cells.find((x) => x.index === picked);
        if (c && c.col >= box.firstCol && c.col <= box.lastCol) {
          const { x, y } = cellCentre(box, c);
          ctx.strokeStyle = ink.accent;
          ctx.lineWidth = 2;
          ctx.strokeRect(x - box.pitch / 2, y - box.pitch / 2, box.pitch, box.pitch);
        }
      }
    },
    [layout, topModel, picked],
  );

  const { ref, size } = useStage({ aspect: ASPECT, enterMs: phone ? 2000 : 2800, idle: true, reduced, replayToken, dark, phone, draw });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = size.current;
    const cell = nearestCell(layout, gridBox(layout, w, h, phone), e.clientX - rect.left, e.clientY - rect.top);
    if (cell) onPick(cell.index);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Pixel garden: a plant for each day, taller for more use and coloured by the model used most. The figures are in the text and table."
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
  blurb: 'Plants grow with use, through the seasons',
  Stage: GardenStage,
  chart: { barRadius: 0, barEase: 'steps(8, end)', lineDash: [2, 3], lineGlow: false },
};
