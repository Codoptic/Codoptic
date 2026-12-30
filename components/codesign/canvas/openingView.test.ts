import { describe, expect, it } from 'vitest';
import { boardView, openingView, READABLE_ZOOM } from './openingView';
import type { View } from './viewport';

const row = (n: number, w = 1920, h = 1080, gap = 48) => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, x: i * (w + gap), y: 0, w, h }));
const saved: View = { x: 10, y: 20, zoom: 0.5 };

describe('openingView', () => {
  it('shows the whole page when it reads at a readable size', () => {
    const boards = row(2, 400, 300);
    const view = openingView({ boards, viewport: { w: 1200, h: 700 }, saved: null, phone: false });
    expect(view.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
    expect(view.x).toBeLessThan(0);
  });

  it('opens on the first board, large, with the next one peeking in, when the whole page would be tiny', () => {
    const boards = row(5);
    const view = openingView({ boards, viewport: { w: 1200, h: 700 }, saved: null, phone: false });
    expect(view.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
    // The first board starts near the left edge of the window, and the second starts before the window's right edge.
    expect(view.x).toBeGreaterThan(-40);
    expect(view.x).toBeLessThan(0);
    const secondLeft = (boards[1]!.x - view.x) * view.zoom;
    expect(secondLeft).toBeLessThan(1200);
  });

  it('on a phone opens on the first board fitted to the width', () => {
    const boards = row(5, 1080, 1350);
    const view = openingView({ boards, viewport: { w: 390, h: 844 }, saved: null, phone: true });
    expect(view.zoom * 1080).toBeCloseTo(390 - 2 * 16, 0);
  });

  it('keeps the last view a person had, when there is one', () => {
    expect(openingView({ boards: row(5), viewport: { w: 1200, h: 700 }, saved, phone: false })).toEqual(saved);
  });
});

describe('boardView', () => {
  it('fits one board to the window, for moving from board to board on a phone', () => {
    const view = boardView({ id: 'b1', x: 1128, y: 0, w: 1080, h: 1350 }, { w: 390, h: 844 }, true);
    expect(view.zoom * 1080).toBeCloseTo(390 - 2 * 16, 0);
    expect(view.x).toBeCloseTo(1128 - 16 / view.zoom, 3);
  });
});
