import { describe, expect, it } from 'vitest';
import { FIT_PAD, fitViewport, keepCentre, unionBox, zoomAbout, type Box } from '../canvasView';

/** Where a scene point lands on screen for a view: pixel = view + scale * point. */
const toScreen = (view: { x: number; y: number; scale: number }, p: { x: number; y: number }) => ({
  x: view.x + view.scale * p.x,
  y: view.y + view.scale * p.y,
});

describe('canvas framing', () => {
  const layoutBox: Box = { x: 0, y: 0, width: 400, height: 300 };

  it('frames a node dragged far outside the layout box, so it opens in view', () => {
    // The layout is 400 by 300, but a saved drag has moved a node to x 1200. The old fit ignored it and opened off screen.
    const drawn = unionBox(layoutBox, { x: 1200, y: 0, width: 160, height: 80 });
    const size = { w: 800, h: 600 };
    const view = fitViewport(drawn, size);
    const right = toScreen(view, { x: 1360, y: 80 });
    expect(right.x).toBeGreaterThanOrEqual(0);
    expect(right.x).toBeLessThanOrEqual(size.w);
    const left = toScreen(view, { x: drawn.x, y: drawn.y });
    expect(left.x).toBeGreaterThanOrEqual(0);
  });

  it('centres the whole picture in the canvas', () => {
    const size = { w: 900, h: 500 };
    const view = fitViewport(layoutBox, size);
    const centre = toScreen(view, { x: 200, y: 150 });
    expect(centre.x).toBeCloseTo(size.w / 2, 5);
    expect(centre.y).toBeCloseTo(size.h / 2, 5);
  });

  it('keeps the whole picture inside the margin, without cropping', () => {
    const size = { w: 500, h: 400 };
    const view = fitViewport(layoutBox, size);
    const topLeft = toScreen(view, { x: 0, y: 0 });
    const bottomRight = toScreen(view, { x: 400, y: 300 });
    expect(topLeft.x).toBeGreaterThanOrEqual(FIT_PAD * 0.5);
    expect(bottomRight.x).toBeLessThanOrEqual(size.w - FIT_PAD * 0.5);
    expect(bottomRight.y).toBeLessThanOrEqual(size.h - FIT_PAD * 0.5);
  });

  it('keeps the same part of the picture in the middle when the canvas resizes, at the reader zoom', () => {
    const view = { x: -100, y: -50, scale: 0.8 };
    const from = { w: 1000, h: 700 };
    const to = { w: 600, h: 700 };
    const before = { x: (from.w / 2 - view.x) / view.scale, y: (from.h / 2 - view.y) / view.scale };
    const next = keepCentre(view, from, to);
    expect(next.scale).toBe(0.8);
    const after = toScreen(next, before);
    expect(after.x).toBeCloseTo(to.w / 2, 5);
    expect(after.y).toBeCloseTo(to.h / 2, 5);
  });

  it('zooms about the pointer, so the point under it stays put', () => {
    const view = { x: 40, y: 30, scale: 1 };
    const anchor = { x: 220, y: 160 };
    const under = { x: (anchor.x - view.x) / view.scale, y: (anchor.y - view.y) / view.scale };
    const next = zoomAbout(view, 2.5, anchor);
    const landed = toScreen(next, under);
    expect(landed.x).toBeCloseTo(anchor.x, 5);
    expect(landed.y).toBeCloseTo(anchor.y, 5);
  });
});
