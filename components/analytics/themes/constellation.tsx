'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';
import { cellCentre, gridBox, nearestCell } from './geometry';
import { seeded } from '../sample';

/** Constellation: a star for each active day, brighter for more use. Runs of days in a row are joined into figures. */

const ASPECT = 2.6;

function ConstellationStage({ report, dark, reduced, phone, picked, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  // Stars are placed in date order, so the sky fills up from the first day to the last.
  const active = useMemo(() => report.days.map((d, i) => ({ i, tokens: d.tokens })).filter((x) => x.tokens > 0), [report.days]);
  // Background dust, drawn from a seed so the sky is the same every time.
  const dust = useMemo(() => {
    const rand = seeded(report.days.length + 7);
    return Array.from({ length: 60 }, () => ({ x: rand(), y: rand(), r: 0.4 + rand() * 0.8, layer: rand() < 0.5 ? 0.3 : 0.7 }));
  }, [report.days.length]);

  const draw = useCallback(
    ({ ctx, w, h, p, t, dark: isDark, phone: isPhone }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean }) => {
      const ink = inkFor(isDark);
      const box = gridBox(layout, w, h, isPhone);
      // Parallax dust: two layers drift at different speeds while the sky idles.
      for (const d of dust) {
        const drift = Math.sin(t * 0.15 + d.x * 6) * 6 * d.layer;
        ctx.globalAlpha = 0.25 + 0.25 * d.layer;
        ctx.fillStyle = ink.muted;
        ctx.beginPath();
        ctx.arc(d.x * w + drift, d.y * h, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const pos = (i: number) => cellCentre(box, layout.cells[i]!);
      const shown = (i: number) => {
        const c = layout.cells[i]!;
        return c.col >= box.firstCol && c.col <= box.lastCol;
      };
      const starsOn = Math.floor(p * active.length);
      // Figures: consecutive days join into one line.
      ctx.strokeStyle = kindHue('chat', isDark);
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = 0.5;
      for (let j = 1; j < starsOn; j++) {
        const a = active[j - 1]?.i ?? 0;
        const b = active[j]?.i ?? 0;
        const ca = layout.cells[a];
        const cb = layout.cells[b];
        if (!ca || !cb) continue;
        // Consecutive days, or the Sunday after a Saturday, make one figure.
        if (b !== a + 1 && !(cb.col === ca.col + 1 && cb.row === 0 && ca.row === 6)) continue;
        if (!shown(a) || !shown(b)) continue;
        const pa = pos(a);
        const pb = pos(b);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      for (let j = 0; j < starsOn; j++) {
        const { i, tokens } = active[j]!;
        if (!shown(i)) continue;
        const c = layout.cells[i]!;
        const { x, y } = pos(i);
        const level = c.level;
        const twinkle = 0.85 + 0.15 * Math.sin(t * 2 + j);
        ctx.globalAlpha = (0.35 + 0.65 * level) * twinkle * Math.min(1, (p * active.length - j) / 2 + 0.5);
        ctx.fillStyle = isDark ? '#eceef6' : '#1f3fe0';
        ctx.beginPath();
        ctx.arc(x, y, box.size * (0.12 + 0.28 * level), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        void tokens;
      }
      if (picked !== null) {
        const c = layout.cells.find((x) => x.index === picked);
        if (c && shown(picked)) {
          const { x, y } = cellCentre(box, c);
          ctx.strokeStyle = ink.accent;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, y, box.size * 0.7, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    },
    [layout, active, dust, picked],
  );

  const { ref, size } = useStage({ aspect: ASPECT, enterMs: phone ? 1800 : 2500, idle: true, reduced, replayToken, dark, phone, draw });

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
      aria-label="Constellation: a star for each active day, brighter for more use, with runs of days joined. The figures are in the text and table."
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
  blurb: 'Active days are stars, and streaks join into figures',
  Stage: ConstellationStage,
  chart: { barRadius: 4, barEase: 'ease-out', lineDash: [], lineGlow: true },
};
