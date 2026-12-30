import { describe, expect, it } from 'vitest';
import { fitRect, MAX_ZOOM, MIN_ZOOM, panBy, screenToWorld, worldToScreen, wheelToView, zoomAt, zoomTo, type View } from './viewport';

const view: View = { x: 100, y: 50, zoom: 2 };

describe('viewport coordinates', () => {
  it('maps a screen point to the world and back', () => {
    const world = screenToWorld(view, { x: 300, y: 250 });
    expect(world).toEqual({ x: 250, y: 175 });
    expect(worldToScreen(view, world)).toEqual({ x: 300, y: 250 });
  });
});

describe('zoom', () => {
  it('keeps the point under the pointer where it was', () => {
    const anchor = { x: 400, y: 300 };
    const before = screenToWorld(view, anchor);
    const next = zoomAt(view, anchor, 1.5);
    expect(next.zoom).toBeCloseTo(3);
    expect(screenToWorld(next, anchor)).toEqual(expect.objectContaining({ x: expect.closeTo(before.x, 6), y: expect.closeTo(before.y, 6) }));
  });

  it('clamps to the smallest and largest zoom', () => {
    expect(zoomAt(view, { x: 0, y: 0 }, 1e9).zoom).toBe(MAX_ZOOM);
    expect(zoomAt(view, { x: 0, y: 0 }, 1e-9).zoom).toBe(MIN_ZOOM);
  });

  it('sets an exact zoom, such as 100 per cent, about the viewport centre', () => {
    const size = { w: 1000, h: 800 };
    const centre = { x: 500, y: 400 };
    const next = zoomTo(view, size, 1);
    expect(next.zoom).toBe(1);
    expect(screenToWorld(next, centre)).toEqual(screenToWorld(view, centre));
  });
});

describe('pan', () => {
  it('moves the view by screen pixels, so content follows the hand', () => {
    expect(panBy(view, { dx: 20, dy: -10 })).toEqual({ x: 100 - 10, y: 50 + 5, zoom: 2 });
  });
});

describe('fit', () => {
  it('fits a rectangle inside the viewport with padding and centres it', () => {
    const next = fitRect({ x: 0, y: 0, w: 400, h: 200 }, { w: 800, h: 600 }, 40);
    expect(next.zoom).toBe(1);
    expect(worldToScreen(next, { x: 200, y: 100 })).toEqual({ x: 400, y: 300 });
  });

  it('does not zoom in past 100 per cent for a small board unless asked to', () => {
    expect(fitRect({ x: 0, y: 0, w: 10, h: 10 }, { w: 800, h: 600 }, 0).zoom).toBe(1);
  });

  it('zooms in to fill the viewport when asked to enlarge', () => {
    expect(fitRect({ x: 0, y: 0, w: 400, h: 200 }, { w: 800, h: 600 }, 40, { enlarge: true }).zoom).toBeCloseTo(1.8);
  });
});

describe('wheel and trackpad', () => {
  it('pans on a plain wheel or two-finger scroll, so scrolling down moves the content up', () => {
    expect(wheelToView(view, { deltaX: 0, deltaY: 30, ctrlKey: false, anchor: { x: 0, y: 0 } })).toEqual({ x: 100, y: 65, zoom: 2 });
  });

  it('zooms on pinch, which the browser reports as ctrl plus wheel', () => {
    const next = wheelToView(view, { deltaX: 0, deltaY: -100, ctrlKey: true, anchor: { x: 400, y: 300 } });
    expect(next.zoom).toBeGreaterThan(2);
  });
});
