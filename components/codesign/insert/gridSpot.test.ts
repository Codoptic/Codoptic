import { describe, expect, it } from 'vitest';
import { GRID_WIDTH, gridSpot } from './gridSpot';

const room = { w: 1000, h: 700 };

describe('gridSpot', () => {
  it('sits beside the element on its right, at its top, when there is room', () => {
    expect(gridSpot({ x: 100, y: 100, w: 200, h: 100 }, room)).toEqual({ left: 312, top: 100 });
  });

  it('moves to the left of the element when the right has no room', () => {
    const spot = gridSpot({ x: 700, y: 100, w: 200, h: 100 }, room);
    expect(spot.left).toBe(700 - GRID_WIDTH - 12);
    expect(spot.top).toBe(100);
  });

  it('keeps the editor on the canvas when the element is low on it', () => {
    const spot = gridSpot({ x: 100, y: 650, w: 200, h: 40 }, room);
    expect(spot.top).toBeLessThanOrEqual(room.h - 8 - 240);
    expect(spot.top).toBeGreaterThanOrEqual(8);
  });

  it('goes under a wide element, never on top of it, and over it when it is low', () => {
    expect(gridSpot({ x: 200, y: 200, w: 600, h: 100 }, room)).toEqual({ left: 200, top: 312 });
    expect(gridSpot({ x: 200, y: 500, w: 600, h: 100 }, room)).toEqual({ left: 200, top: 500 - 12 - 240 });
  });
});
