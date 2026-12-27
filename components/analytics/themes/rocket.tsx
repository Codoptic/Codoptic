'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout, formatInt, formatShort } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';

/** Rocket Ascent: the altitude is the running total. Each busy day is a burst, and the busiest three are stage separations. */

const ASPECT = 1.6;

function RocketStage({ report, dark, reduced, phone, preview, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  const running = useMemo(() => {
    const out: number[] = [];
    let total = 0;
    for (const d of report.days) {
      total += d.tokens;
      out.push(total);
    }
    return out;
  }, [report.days]);
  const separations = useMemo(() => {
    return report.days
      .map((d, i) => ({ i, tokens: d.tokens }))
      .filter((x) => x.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 3)
      .map((x) => x.i)
      .sort((a, b) => a - b);
  }, [report.days]);

  const draw = useCallback(
    ({ ctx, w, h, p, dark: isDark, phone: isPhone, preview }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean; preview: boolean }) => {
      const ink = inkFor(isDark);
      const padX = isPhone ? 14 : 30;
      const floor = h - 26;
      const top = 48;
      const total = running.length ? running[running.length - 1]! : 0;
      // Layers of sky: each band is a stage of the air, lighter as it climbs.
      const bands = 4;
      for (let b = 0; b < bands; b++) {
        ctx.fillStyle = isDark ? `rgba(125,149,255,${0.03 + b * 0.02})` : `rgba(31,63,224,${0.03 + b * 0.02})`;
        ctx.fillRect(0, floor - ((b + 1) * (floor - top)) / bands, w, (floor - top) / bands);
      }
      const n = report.days.length;
      const xAt = (i: number) => padX + (n > 1 ? (i / (n - 1)) * (w - padX * 2) : (w - padX * 2) / 2);
      const yAt = (v: number) => (total > 0 ? floor - (v / total) * (floor - top) : floor);
      const k = p * Math.max(0, n - 1);
      const k0 = Math.floor(k);
      const frac = k - k0;
      const v0 = running[Math.min(k0, n - 1)]! ?? 0;
      const v1 = running[Math.min(k0 + 1, n - 1)]! ?? v0;
      const vNow = v0 + (v1 - v0) * frac;
      // The trail climbs to where the rocket is.
      ctx.strokeStyle = ink.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(xAt(0), floor);
      for (let i = 0; i <= Math.min(k0, n - 1); i++) ctx.lineTo(xAt(i), yAt(running[i]!));
      ctx.lineTo(xAt(k), yAt(vNow));
      ctx.stroke();
      // Bursts: one for each busy day already passed.
      for (let i = 0; i <= Math.min(k0, n - 1); i++) {
        const c = layout.cells[i]!;
        if (!c || c.tokens <= 0) continue;
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = kindHue('chat', isDark);
        ctx.beginPath();
        ctx.arc(xAt(i), yAt(running[i]!), (isPhone ? 2 : 3) + 7 * c.level, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // Stage separations: the three busiest days. Previews leave the words out.
      ctx.font = `${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'alphabetic';
      separations.forEach((i, s) => {
        if (i > k0 || preview) return;
        ctx.strokeStyle = kindHue('helper', isDark);
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xAt(i), yAt(running[i]!));
        ctx.lineTo(xAt(i), top - 6);
        ctx.stroke();
        ctx.setLineDash([]);
        // Labels step up one line each, and stay inside the stage at the right edge.
        ctx.fillStyle = ink.text;
        ctx.fillText(`Stage ${s + 1}`, Math.min(xAt(i) + 6, w - padX - 56), top - 8 - s * 16);
      });
      // The rocket.
      const rx = xAt(k);
      const ry = yAt(vNow);
      const flame = 6 + 4 * Math.abs(Math.sin(p * 30));
      ctx.save();
      ctx.translate(rx, ry);
      ctx.fillStyle = kindHue('helper', isDark);
      ctx.beginPath();
      ctx.moveTo(0, flame);
      ctx.lineTo(-4, 4);
      ctx.lineTo(4, 4);
      ctx.fill();
      ctx.fillStyle = ink.text;
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(-5, 4);
      ctx.lineTo(5, 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (preview) return;
      ctx.fillStyle = ink.muted;
      ctx.fillText(`Altitude ${formatShort(vNow)} tokens`, padX, floor + 18);
      ctx.textAlign = 'right';
      ctx.fillText(formatInt(total) + ' in all', w - padX, floor + 18);
      ctx.textAlign = 'left';
    },
    [report.days, running, separations, layout],
  );

  const { ref } = useStage({ aspect: ASPECT, enterMs: phone ? 2000 : 2800, idle: true, reduced, replayToken, dark, phone, preview: Boolean(preview), draw });

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Rocket ascent: the climb is the running total, with bursts for busy days and the three busiest marked as stage separations. The figures are in the text and table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerDown={() => onPick(null)}
    />
  );
}

export const rocketAscent: AnalyticsTheme = {
  id: 'rocket',
  name: 'Rocket Ascent',
  blurb: 'The running total climbs; busy days are stage separations',
  Stage: RocketStage,
  chart: { barRadius: 0, barEase: 'cubic-bezier(0.16, 1, 0.3, 1)', lineDash: [], lineGlow: true },
};
