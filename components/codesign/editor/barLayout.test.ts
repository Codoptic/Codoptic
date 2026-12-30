import { describe, expect, it } from 'vitest';
import { barSlots, barSpot, unionRect } from './barLayout';

const base = { kind: 'elements' as const, count: 1, alignable: 1, canGroup: false, canUngroup: false };

describe('barSlots', () => {
  it('shows rename and the edit buttons for one board', () => {
    expect(barSlots({ ...base, kind: 'boards', alignable: 0 })).toEqual(['rename', 'duplicate', 'lock', 'delete']);
  });

  it('shows the six align buttons and no spacing for two boards', () => {
    expect(barSlots({ ...base, kind: 'boards', count: 2, alignable: 2 })).toEqual([
      'align-left', 'align-centre-x', 'align-right', 'align-top', 'align-centre-y', 'align-bottom', 'divider', 'duplicate', 'lock', 'delete',
    ]);
  });

  it('adds spacing once three boards are chosen', () => {
    const slots = barSlots({ ...base, kind: 'boards', count: 3, alignable: 3 });
    expect(slots).toContain('distribute-x');
    expect(slots).toContain('distribute-y');
  });

  it('offers group, layer order and ungroup for elements, in their own sections', () => {
    expect(barSlots({ ...base, count: 2, alignable: 2, canGroup: true })).toEqual([
      'align-left', 'align-centre-x', 'align-right', 'align-top', 'align-centre-y', 'align-bottom', 'divider',
      'group', 'divider', 'forward', 'back', 'divider', 'duplicate', 'lock', 'delete',
    ]);
    expect(barSlots({ ...base, canUngroup: true })).toEqual(['ungroup', 'divider', 'forward', 'back', 'divider', 'duplicate', 'lock', 'delete']);
  });

  it('leaves out align when fewer than two elements can be moved', () => {
    expect(barSlots({ ...base, count: 2, alignable: 1 })).toEqual(['forward', 'back', 'divider', 'duplicate', 'lock', 'delete']);
  });
});

describe('unionRect', () => {
  it('returns the smallest rectangle holding every rectangle', () => {
    expect(unionRect([{ x: 10, y: 10, w: 20, h: 20 }, { x: 0, y: 25, w: 5, h: 5 }])).toEqual({ x: 0, y: 10, w: 30, h: 20 });
  });
});

describe('barSpot', () => {
  const anchor = { x: 100, y: 200, w: 50, h: 20 };
  const bar = { w: 100, h: 40 };
  const room = { w: 800, h: 600 };

  it('sits above the selection, centred on it, when that side is clear', () => {
    expect(barSpot(anchor, bar, room, [])).toEqual({ left: 75, top: 154 });
  });

  it('moves below the selection rather than cover another element above it', () => {
    const above = { x: 60, y: 150, w: 200, h: 30 };
    expect(barSpot(anchor, bar, room, [above])).toEqual({ left: 75, top: 226 });
  });

  it('goes below, over a drawing, rather than over another bar', () => {
    const anchor = { x: 100, y: 200, w: 400, h: 20 };
    const bar = { w: 180, h: 36 };
    const room = { w: 900, h: 700 };
    const chart = { x: 100, y: 225, w: 400, h: 200 };
    const textBar = { x: 100, y: 156, w: 300, h: 36 };
    expect(barSpot(anchor, bar, room, [chart], [textBar]).top).toBeGreaterThan(anchor.y);
    // With a bar on each side it stands past one of them.
    const spot = barSpot(anchor, bar, room, [], [textBar, { x: 100, y: 224, w: 300, h: 44 }]);
    expect(spot).toEqual({ left: 408, top: 156 });
  });

  it('keeps above when both sides are covered', () => {
    const above = { x: 60, y: 150, w: 200, h: 30 };
    const below = { x: 60, y: 224, w: 200, h: 30 };
    expect(barSpot(anchor, bar, room, [above, below])).toEqual({ left: 75, top: 154 });
  });
});
