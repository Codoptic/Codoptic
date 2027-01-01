import { describe, expect, it } from 'vitest';
import { gapCentre, gapsTo, snapAll, snapMove, snapSpacing, snapToGrid, type Snapped } from './snap';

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

describe('gaps above and below', () => {
  it('reports the neighbours above and below as well as left and right', () => {
    const moving = { x: 40, y: 100, w: 20, h: 20 };
    const others = [
      { x: 40, y: 40, w: 20, h: 20 }, // 40 px above
      { x: 40, y: 170, w: 20, h: 20 }, // 50 px below
      { x: 80, y: 100, w: 10, h: 20 }, // 20 px right
    ];
    expect(gapsTo(moving, others)).toEqual([
      { side: 'right', px: 20 },
      { side: 'above', px: 40 },
      { side: 'below', px: 50 },
    ]);
  });
});

describe('snapSpacing', () => {
  // Two boxes in one row: 0..100 and 200..300, so the gap between them is 100 px.
  const row = [
    { x: 0, y: 0, w: 100, h: 50 },
    { x: 200, y: 0, w: 100, h: 50 },
  ];

  it('snaps a box that sits in the middle of the gap to equal gaps on both sides', () => {
    // A 50 px box at x=125 has 25 px on each side. Starting from x=120 it should snap to 125.
    const result = snapSpacing({ x: 120, y: 0, w: 50, h: 50 }, row, 6);
    expect(result.dx).toBe(5);
    expect(result.gaps).toEqual([
      { side: 'left', px: 25 },
      { side: 'right', px: 25 },
    ]);
  });

  it('snaps a box placed after the second box to the same gap as the two were apart', () => {
    // The gap is 100 px, so a box 50 px wide sits at x=400 (100 px right of the second box).
    expect(snapSpacing({ x: 404, y: 0, w: 50, h: 50 }, row, 6).dx).toBe(-4);
  });

  it('leaves the box alone when no equal gap is within the threshold', () => {
    expect(snapSpacing({ x: 150, y: 0, w: 50, h: 50 }, row, 6)).toEqual({ dx: 0, dy: 0, gaps: [] });
  });

  it('does not snap to a gap between boxes in different rows', () => {
    const far = [
      { x: 0, y: 0, w: 100, h: 50 },
      { x: 200, y: 300, w: 100, h: 50 },
    ];
    expect(snapSpacing({ x: 120, y: 0, w: 50, h: 50 }, far, 6).dx).toBe(0);
  });
});

describe('snapAll', () => {
  it('uses the edge snap first, and the equal gap only on an axis with no edge snap', () => {
    const row = [
      { x: 0, y: 0, w: 100, h: 50 },
      { x: 200, y: 0, w: 100, h: 50 },
    ];
    const result = snapAll({ x: 120, y: 0, w: 50, h: 50 }, row, 6);
    expect(result.dx).toBe(5);
    expect(result.gaps.map((g) => g.side)).toEqual(['left', 'right']);
  });
});

describe('snapAll keeps an exact edge alignment', () => {
  it('does not pull a box off an edge it is already on to meet an equal gap', () => {
    // A and B are 10 px apart, so a box 10 px right of B (-3) is an equal-gap spot. The moving box is exactly on E's left edge.
    const a = { x: -43, y: 0, w: 10, h: 50 };
    const b = { x: -23, y: 0, w: 10, h: 50 };
    const e = { x: 0, y: 100, w: 10, h: 50 };
    const result = snapAll({ x: 0, y: 0, w: 10, h: 50 }, [a, b, e], 6);
    expect(result.dx).toBe(0);
    expect(result.guides.some((g) => g.axis === 'x')).toBe(true);
  });
});

describe('gapCentre', () => {
  it('puts a label in the middle of the gap it measures', () => {
    const box = { x: 100, y: 100, w: 50, h: 40 };
    expect(gapCentre(box, { side: 'right', px: 20 })).toEqual({ x: 160, y: 120 });
    expect(gapCentre(box, { side: 'left', px: 20 })).toEqual({ x: 90, y: 120 });
    expect(gapCentre(box, { side: 'above', px: 40 })).toEqual({ x: 125, y: 80 });
    expect(gapCentre(box, { side: 'below', px: 10 })).toEqual({ x: 125, y: 145 });
  });
});
