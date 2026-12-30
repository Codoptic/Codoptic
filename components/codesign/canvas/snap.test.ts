import { describe, expect, it } from 'vitest';
import { gapsTo, snapMove, snapToGrid, type Snapped } from './snap';

const board = { x: 0, y: 0, w: 100, h: 100 };

describe('snapToGrid', () => {
  it('rounds to the nearest grid step, including below zero', () => {
    expect(snapToGrid(13, 8)).toBe(16);
    expect(snapToGrid(-13, 8)).toBe(-16);
    expect(snapToGrid(12, 8)).toBe(16);
  });
});

describe('snapMove', () => {
  const others = [{ x: 100, y: 0, w: 50, h: 50 }];

  it('snaps the right edge of the moving box to the left edge of another within the threshold', () => {
    const result: Snapped = snapMove({ x: 56, y: 200, w: 40, h: 20 }, others, 4);
    expect(result.dx).toBe(4);
    expect(result.guides).toEqual([{ axis: 'x', at: 100, from: 0, to: 220 }]);
  });

  it('leaves the box alone when nothing is within the threshold', () => {
    expect(snapMove({ x: 0, y: 200, w: 10, h: 10 }, others, 4)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('snaps to a centre line', () => {
    const result = snapMove({ x: 0, y: 0, w: 40, h: 40 }, [{ x: 0, y: 100, w: 200, h: 10 }], 3);
    expect(result.dx).toBe(0);
    expect(result.dy).toBe(0);
    const centred = snapMove({ x: 81, y: 0, w: 40, h: 40 }, [{ x: 0, y: 100, w: 200, h: 10 }], 3);
    expect(centred.dx).toBe(-1);
  });
});

describe('gapsTo', () => {
  it('reports the distance to the nearest neighbour on each side that overlaps it', () => {
    const gaps = gapsTo({ x: 40, y: 40, w: 20, h: 20 }, [
      { x: 0, y: 40, w: 10, h: 20 },
      { x: 80, y: 40, w: 10, h: 20 },
      { x: 80, y: 200, w: 10, h: 20 },
    ]);
    expect(gaps).toEqual([
      { side: 'left', px: 30 },
      { side: 'right', px: 20 },
    ]);
  });
});
