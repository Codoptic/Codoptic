'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';

/** One painted frame. `p` runs 0 to 1 over the enter animation; `t` is seconds since it started, for idle motion. */
export interface Frame {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  p: number;
  t: number;
  dark: boolean;
  phone: boolean;
  /** A picker preview: small, so the labels are left out. */
  preview: boolean;
}

/** How long the idle drift runs after the enter animation, in ms. */
export const IDLE_MS = 12_000;

export interface StageOptions {
  /** Width over height. The canvas keeps this shape as its width changes. */
  aspect: number;
  /** Length of the enter animation, in ms. */
  enterMs: number;
  /** Stage height for a width, when the picture decides its own height (a board that fills the width). Overrides `aspect`. */
  heightFor?: (w: number) => number;
  /** True when motion goes on after the enter animation (a slow idle loop). */
  idle: boolean;
  reduced: boolean;
  replayToken: number;
  dark: boolean;
  phone: boolean;
  preview?: boolean;
  draw: (frame: Frame) => void;
}

/**
 * Runs one canvas: sizes it for the device pixel ratio, runs the enter animation once, and keeps running only while the canvas is on
 * screen and the tab is visible. Reduced motion paints the finished picture once and never starts the loop.
 */
export function useStage(options: StageOptions) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const latest = useRef(options);
  const startedAt = useRef(0);
  // Set after each render, before any effect or frame reads it.
  useLayoutEffect(() => {
    latest.current = options;
  });
  const visible = useRef(true);
  const frameId = useRef<number | null>(null);
  const resizeNow = useRef<() => void>(() => {});

  const paint = (p: number, t: number) => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { w, h } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const o = latest.current;
    o.draw({ ctx, w, h, p, t, dark: o.dark, phone: o.phone, preview: Boolean(o.preview) });
  };

  const shouldRun = () => !latest.current.reduced && visible.current && !document.hidden;

  // A picture is still once it has settled: the idle drift runs for a short time after the enter animation, then stops.
  const settled = (elapsed: number) => elapsed > latest.current.enterMs + IDLE_MS;

  const tick = () => {
    frameId.current = null;
    const o = latest.current;
    const elapsed = performance.now() - startedAt.current;
    const p = Math.min(1, elapsed / o.enterMs);
    paint(p, elapsed / 1000);
    if ((p < 1 || (o.idle && !settled(elapsed))) && shouldRun()) frameId.current = requestAnimationFrame(tick);
  };

  const kick = () => {
    if (frameId.current !== null || !shouldRun()) return;
    frameId.current = requestAnimationFrame(tick);
  };

  // Sizing: the canvas takes its parent's width, and its height from the aspect ratio.
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const resize = () => {
      const w = Math.round(canvas.getBoundingClientRect().width || canvas.clientWidth);
      if (w <= 0) return;
      const h = Math.round(latest.current.heightFor ? latest.current.heightFor(w) : w / latest.current.aspect);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      size.current = { w, h };
      canvas.style.height = `${h}px`;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (latest.current.reduced) paint(1, 0);
      else paint(Math.min(1, (performance.now() - startedAt.current) / latest.current.enterMs), (performance.now() - startedAt.current) / 1000);
      kick();
    };
    resizeNow.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    return () => observer.disconnect();
    // The loop reads its options from `latest`; resizing is about the element, not the options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replay: restart the enter animation from zero.
  useEffect(() => {
    startedAt.current = performance.now();
    if (latest.current.reduced) {
      paint(1, 0);
      return;
    }
    if (frameId.current !== null) cancelAnimationFrame(frameId.current);
    frameId.current = null;
    kick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.replayToken, options.reduced]);

  // Repaint when the data, colours or phone layout change, without restarting the enter animation. A new height rule re-sizes the canvas.
  useEffect(() => {
    resizeNow.current();
    if (latest.current.reduced) paint(1, 0);
    else paint(Math.min(1, (performance.now() - startedAt.current) / latest.current.enterMs), (performance.now() - startedAt.current) / 1000);
    kick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.draw, options.dark, options.phone]);

  // Pause off screen and in a hidden tab.
  useEffect(() => {
    const canvas = ref.current;
    const onVisibility = () => {
      if (!document.hidden) kick();
      else if (frameId.current !== null) {
        cancelAnimationFrame(frameId.current);
        frameId.current = null;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    let io: IntersectionObserver | undefined;
    if (canvas && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        visible.current = entry.isIntersecting;
        if (entry.isIntersecting) kick();
        else if (frameId.current !== null) {
          cancelAnimationFrame(frameId.current);
          frameId.current = null;
        }
      });
      io.observe(canvas);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      io?.disconnect();
      if (frameId.current !== null) cancelAnimationFrame(frameId.current);
      frameId.current = null;
    };
  }, []);

  return { ref, size };
}
