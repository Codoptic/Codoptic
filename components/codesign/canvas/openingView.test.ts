import { describe, expect, it } from 'vitest';
import { boardView, openingView, READABLE_ZOOM, sheetView } from './openingView';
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

describe('room for the board name', () => {
  // The name sits 24 px above its board, so the top of the board must start below that, under the header.
  const boardTopOnScreen = (board: { y: number }, view: View) => (board.y - view.y) * view.zoom;

  it('leaves the first board\'s name in view when the whole page opens', () => {
    const boards = row(1, 2000, 1500);
    const view = openingView({ boards, viewport: { w: 1200, h: 700 }, saved: null, phone: false });
    expect(boardTopOnScreen(boards[0]!, view)).toBeGreaterThanOrEqual(28);
  });

  it('leaves the first board\'s name in view when the first board opens large', () => {
    const boards = row(5);
    const view = openingView({ boards, viewport: { w: 1200, h: 700 }, saved: null, phone: false });
    expect(boardTopOnScreen(boards[0]!, view)).toBeGreaterThanOrEqual(28);
  });

  it('leaves the name in view on a phone', () => {
    const boards = row(5, 1080, 1350);
    const view = openingView({ boards, viewport: { w: 390, h: 844 }, saved: null, phone: true });
    expect(boardTopOnScreen(boards[0]!, view)).toBeGreaterThanOrEqual(28);
  });
});

describe('sheetView', () => {
  it('fits a board wholly inside the canvas area left above an open sheet, with its name room', () => {
    const board = { x: 0, y: 0, w: 390, h: 844 };
    const canvas = { w: 390, h: 290 };
    const view = sheetView(board, canvas);
    const top = (board.y - view.y) * view.zoom;
    const bottom = (board.y + board.h - view.y) * view.zoom;
    expect(top).toBeGreaterThanOrEqual(28);
    expect(bottom).toBeLessThanOrEqual(canvas.h);
    expect(view.zoom * board.h).toBeGreaterThan(200);
  });
});

describe('sheetView focus', () => {
  it('fits the selected element, not the whole board, so it reads at a usable size above the sheet', () => {
    const board = { x: 0, y: 0, w: 390, h: 844 };
    const space = { w: 390, h: 260 };
    const focus = { x: 24, y: 120, w: 342, h: 40 };
    const view = sheetView(board, space, focus);
    const top = (focus.y - view.y) * view.zoom;
    const bottom = (focus.y + focus.h - view.y) * view.zoom;
    expect(top).toBeGreaterThanOrEqual(28);
    expect(bottom).toBeLessThanOrEqual(space.h);
    expect(view.zoom).toBeGreaterThan(0.6);
  });
});
