'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { gridLayout } from '../grid';
import { inkFor, kindHue } from '../palette';
import type { AnalyticsTheme, StageProps } from './types';
import type { TerrainHandle } from './terrain3d';
import { useStage } from './useStage';

/**
 * Synthwave Terrain: a flight over a landscape whose ridges are the days. three.js is loaded only when this theme is shown. Without
 * WebGL, or if the GPU drops the context, a 2D ridge line is drawn instead, with the same numbers.
 */

const ASPECT = 2.4;

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

function TerrainStage({ report, dark, reduced, phone, preview, picked, onPick, replayToken }: StageProps) {
  const layout = useMemo(() => gridLayout(report.days), [report.days]);
  const [mode, setMode] = useState<'loading' | '3d' | 'fallback'>('loading');
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<TerrainHandle | null>(null);

  // Ridge heights per column for the 2D fallback: the busiest cell in each week.
  const draw = useCallback(
    ({ ctx, w, h, p, dark: isDark, phone: isPhone }: { ctx: CanvasRenderingContext2D; w: number; h: number; p: number; t: number; dark: boolean; phone: boolean }) => {
      const ink = inkFor(isDark);
      const pad = isPhone ? 8 : 16;
      const cols = Math.max(1, layout.cols);
      const colW = (w - pad * 2) / cols;
      const base = h - pad - 18;
      const top = pad + 10;
      const ridge = new Array<number>(cols).fill(0);
      for (const c of layout.cells) ridge[c.col]! = Math.max(ridge[c.col]!, c.level);
      ctx.beginPath();
      ctx.moveTo(pad, base);
      ridge.forEach((v, i) => ctx.lineTo(pad + i * colW + colW / 2, base - (base - top) * v * p));
      ctx.lineTo(w - pad, base);
      ctx.closePath();
      ctx.fillStyle = kindHue('chat', isDark);
      ctx.globalAlpha = 0.25;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = kindHue('chat', isDark);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = ink.rule;
      ctx.beginPath();
      ctx.moveTo(pad, base);
      ctx.lineTo(w - pad, base);
      ctx.stroke();
    },
    [layout],
  );

  const { ref: canvasRef, size } = useStage({ aspect: ASPECT, enterMs: 2000, idle: false, reduced, replayToken, dark, phone, draw });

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
  }, [layout, dark, reduced, phone, replayToken, preview]);

  const pointAt = (e: React.PointerEvent<HTMLElement>, tap: boolean) => {
    if (mode === '3d' && handle.current) {
      const index = handle.current.pick(e.clientX, e.clientY);
      if (index !== null) onPick(index);
      else if (tap) onPick(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const cols = Math.max(1, layout.cols);
    const pad = phone ? 8 : 16;
    const col = Math.floor(((e.clientX - rect.left) - pad) / ((size.current.w - pad * 2) / cols));
    const cell = layout.cells.find((c) => c.col === col && c.level === Math.max(...layout.cells.filter((x) => x.col === col).map((x) => x.level)));
    if (cell) onPick(cell.index);
    else if (tap) onPick(null);
  };

  return (
    <div
      ref={host}
      className="relative w-full overflow-hidden rounded-md"
      style={{ aspectRatio: String(ASPECT) }}
      role="img"
      aria-label="Synthwave terrain: a landscape whose ridges are the days, higher for more use. The figures are in the text and table."
      tabIndex={0}
      onPointerMove={(e) => pointAt(e, false)}
      onPointerLeave={() => onPick(null)}
      onPointerDown={(e) => pointAt(e, true)}
    >
      <canvas ref={canvasRef} aria-hidden="true" className={`block w-full ${mode === '3d' ? 'invisible' : ''}`} />
      {mode === 'loading' ? <span className="sr-only">Loading the 3D scene</span> : null}
      {mode === 'fallback' ? <span className="sr-only">Drawn in 2D: 3D is not available in this browser.</span> : null}
      <span className="sr-only">{picked === null ? '' : `Day ${report.days[picked]?.day ?? ''} picked`}</span>
    </div>
  );
}

export const synthwaveTerrain: AnalyticsTheme = {
  id: 'terrain',
  name: 'Synthwave Terrain',
  blurb: 'A flight over a 3D landscape of your days',
  Stage: TerrainStage,
  chart: { barRadius: 0, barEase: 'ease-out', lineDash: [], lineGlow: true },
};
