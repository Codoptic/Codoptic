'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout, snakeOrder } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';
import { cellCentre, gridBox, nearestCell } from './geometry';

/** Snake Crawl: a snake eats its way through the active days, oldest first, and leaves a body piece in each one. */

const ASPECT = 2.7;

function SnakeStage({ report, dark, reduced, phone, picked, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  const order = useMemo(() => snakeOrder(report.days), [report.days]);

  const draw = useCallback(
    ({ ctx, w, h, p, t, dark: isDark, phone: isPhone }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean }) => {
      const ink = inkFor(isDark);
      const box = gridBox(layout, w, h, isPhone);
      const accent = kindHue('chat', isDark);
      const eyesOn = isDark ? '#11131c' : '#ffffff';
      // Empty cells: the board.
      for (const c of layout.cells) {
        if (c.col < box.firstCol || c.col > box.lastCol) continue;
        const { x, y } = cellCentre(box, c);
        ctx.fillStyle = ink.empty;
        ctx.beginPath();
        ctx.roundRect(x - box.size / 2, y - box.size / 2, box.size, box.size, box.size * 0.22);
        ctx.fill();
      }
      const n = order.length;
      // The snake's route through the active days, and how far along it the head is.
      const pts = order.map((i) => {
        const c = layout.cells[i]!;
        return cellCentre(box, c);
      });
      const f = n > 1 ? p * (n - 1) : 0;
      const k = Math.min(n - 1, Math.floor(f));
      const frac = n > 1 ? f - k : 0;
      const eaten = n === 0 ? 0 : Math.min(n, Math.floor(f) + 1);
      // Active days not yet eaten keep a faint tint, so the day to come is visible.
      for (let j = 0; j < n; j++) {
        const cell = layout.cells[order[j] ?? -1]!;
        if (j < eaten) continue;
        const { x, y } = cellCentre(box, cell);
        ctx.globalAlpha = 0.22 + 0.2 * cell.level;
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.roundRect(x - box.size / 2, y - box.size / 2, box.size, box.size, box.size * 0.22);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // Body: a line through the eaten days, then a piece in each, bigger and brighter for a busier day.
      if (eaten > 1) {
        ctx.strokeStyle = accent;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = box.size * 0.45;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        const first = pts[0] ?? { x: 0, y: 0 };
        ctx.moveTo(first.x, first.y);
        for (let j = 1; j < eaten; j++) {
          const q = pts[j] ?? first;
          ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      for (let j = 0; j < eaten; j++) {
        const cell = layout.cells[order[j] ?? -1];
        if (!cell) continue;
        const { x, y } = pts[j] ?? { x: 0, y: 0 };
        const r = box.size * (0.32 + 0.22 * cell.level);
        ctx.globalAlpha = 0.6 + 0.4 * cell.level;
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // The head, with eyes and a tongue that flicks while the snake is still moving or waiting.
      // With nothing to eat, the snake waits at the top left of the grid.
      const waiting = { x: box.x0 + box.pitch / 2, y: box.y0 + box.pitch / 2 };
      const at = (j: number) => pts[Math.max(0, Math.min(n - 1, j))] ?? waiting;
      const head = n <= 1 ? at(0) : k < n - 1 ? { x: at(k).x + (at(k + 1).x - at(k).x) * frac, y: at(k).y + (at(k + 1).y - at(k).y) * frac } : at(n - 1);
      // The head faces the way it is moving: towards the next day, or along the last step once the crawl has ended.
      const from = n > 1 ? (k < n - 1 ? head : at(n - 2)) : head;
      const angle = n > 1 ? Math.atan2(head.y - from.y, head.x - from.x) : 0;
      const r = box.size * 0.5;
      ctx.save();
      ctx.translate(head.x, head.y);
      ctx.rotate(angle);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = eyesOn;
      ctx.beginPath();
      ctx.arc(r * 0.35, -r * 0.45, r * 0.16, 0, Math.PI * 2);
      ctx.arc(r * 0.35, r * 0.45, r * 0.16, 0, Math.PI * 2);
      ctx.fill();
      const flick = Math.sin(t * 7) > 0.2 ? 1 : 0.25;
      ctx.strokeStyle = kindHue('helper', isDark);
      ctx.lineWidth = Math.max(1.2, box.size * 0.08);
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.lineTo(r + r * 0.7 * flick, 0);
      ctx.moveTo(r + r * 0.7 * flick, 0);
      ctx.lineTo(r + r * 1.0 * flick, -r * 0.3 * flick);
      ctx.moveTo(r + r * 0.7 * flick, 0);
      ctx.lineTo(r + r * 1.0 * flick, r * 0.3 * flick);
      ctx.stroke();
      ctx.restore();
      // Picked day: an outline, so the chosen square is visible without hover.
      if (picked !== null) {
        const cell = layout.cells.find((c) => c.index === picked);
        if (cell && cell.col >= box.firstCol && cell.col <= box.lastCol) {
          const { x, y } = cellCentre(box, cell);
          ctx.strokeStyle = ink.text;
          ctx.lineWidth = 2;
          ctx.strokeRect(x - box.size / 2 - 2, y - box.size / 2 - 2, box.size + 4, box.size + 4);
        }
      }
    },
    // The picked outline is drawn from `picked`, so it is part of the draw identity.
    [layout, order, picked],
  );

  const { ref, size } = useStage({ aspect: ASPECT, enterMs: phone ? 1600 : 3000, idle: true, reduced, replayToken, dark, phone, draw });

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { w, h } = size.current;
    const cell = nearestCell(layout, gridBox(layout, w, h, phone), x, y);
    if (cell) onPick(cell.index);
    else if (tap) onPick(null);
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="The snake's crawl through the year's active days, one body piece for each. The figures are in the text and table."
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

