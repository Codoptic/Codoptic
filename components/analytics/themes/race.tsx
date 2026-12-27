'use client';

import { useCallback, useMemo } from 'react';
import { gridLayout } from '../grid';
import { inkFor, modelHue } from '../palette';
import { formatInt } from '../grid';
import type { AnalyticsTheme, StageProps } from './types';
import { useStage } from './useStage';

/** Lap Race: each model is a car. Its place on the track is its tokens so far, against the leader's total for the period. */

const ASPECT = 2.2;

function RaceStage({ report, dark, reduced, phone, preview, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  // Running totals per model, one entry per day.
  const cumulative = useMemo(() => {
    const names = report.models.map((m) => m.model);
    let running = names.map(() => 0);
    return names.map((_, mi) => {
      const series: number[] = [];
      running = [...running];
      for (const d of report.days) {
        running[mi]! += d.byModel[names[mi]!] ?? 0;
        series.push(running[mi]!);
      }
      return series;
    });
  }, [report]);
  const leaderTotal = Math.max(1, ...report.models.map((m) => m.tokens));

  const draw = useCallback(
    ({ ctx, w, h, p, dark: isDark, phone: isPhone, preview }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean; preview: boolean }) => {
      const ink = inkFor(isDark);
      const cx = w / 2;
      const cy = h / 2;
      const rx = Math.max(20, w / 2 - (isPhone ? 18 : 40));
      const ry = Math.max(20, h / 2 - 20);
      // The track.
      ctx.strokeStyle = ink.empty;
      ctx.lineWidth = isPhone ? 14 : 20;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      // The start and finish line at the top.
      ctx.strokeStyle = ink.text;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy - ry - (isPhone ? 8 : 12));
      ctx.lineTo(cx + 4, cy - ry + (isPhone ? 8 : 12));
      ctx.stroke();
      const days = Math.max(1, report.days.length - 1);
      const k = p * days;
      const k0 = Math.floor(k);
      const frac = k - k0;
      const standings = report.models.map((m, mi) => {
        const series = cumulative[mi] ?? [];
        const a = series[Math.min(k0, series.length - 1)] ?? 0;
        const b = series[Math.min(k0 + 1, series.length - 1)] ?? a;
        const tokens = a + (b - a) * frac;
        return { m, mi, pos: Math.min(1, tokens / leaderTotal) };
      });
      standings.forEach(({ mi, pos }) => {
        const theta = -Math.PI / 2 + pos * Math.PI * 2;
        const x = cx + Math.cos(theta) * rx;
        const y = cy + Math.sin(theta) * ry;
        ctx.fillStyle = modelHue(mi, isDark);
        ctx.beginPath();
        ctx.arc(x, y, isPhone ? 6 : 8, 0, Math.PI * 2);
        ctx.fill();
      });
      if (preview) return;
      // Finishing order, written out so the ranking never depends on colour.
      const ordered = [...standings].sort((a, b) => b.pos - a.pos);
      ctx.font = `${isPhone ? 13 : 14}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = ink.text;
      ordered.slice(0, 6).forEach(({ m, mi, pos }, rank) => {
        const y = 22 + rank * 18;
        ctx.fillStyle = modelHue(mi, isDark);
        ctx.fillRect(12, y - 5, 10, 10);
        ctx.fillStyle = ink.text;
        const pct = Math.round(pos * 100);
        ctx.fillText(`${rank + 1}. ${m.model}  ${pct}%`, 28, y);
      });
      ctx.fillStyle = ink.muted;
      ctx.fillText(`${formatInt(report.totals.tokens)} tokens`, 12, h - 14);
    },
    [report, cumulative, leaderTotal, layout],
  );

  const { ref } = useStage({ aspect: ASPECT, enterMs: phone ? 2200 : 3000, idle: false, reduced, replayToken, dark, phone, preview: Boolean(preview), draw });

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Lap race: the models' places on the track by tokens over the period. The standings and totals are written on the picture and in the table."
      tabIndex={0}
      className="block w-full touch-manipulation rounded-md"
      onPointerDown={() => onPick(null)}
    />
  );
}

export const lapRace: AnalyticsTheme = {
  id: 'race',
  name: 'Lap Race',
  blurb: 'Models race round the track by their tokens',
  Stage: RaceStage,
  chart: { barRadius: 1, barEase: 'linear', lineDash: [], lineGlow: false },
};
