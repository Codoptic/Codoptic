import { describe, expect, it } from 'vitest';
import { dragShift, gapLabelAt, inFlow } from './dragShift';

describe('dragShift', () => {
  const live = { dx: 30, dy: 12 };

  it('adds the drag offset only for a reordering drag, where the frame does not move the element', () => {
    expect(dragShift({ kind: 'elements', board: 'b', layout: true }, live, 'b')).toEqual({ x: 30, y: 12 });
  });

  it('adds nothing for a free drag, because the frame already reports the moved box', () => {
    expect(dragShift({ kind: 'elements', board: 'b', layout: false }, live, 'b')).toEqual({ x: 0, y: 0 });
  });

  it('adds nothing for another board, a pan, or no drag', () => {
    expect(dragShift({ kind: 'elements', board: 'other', layout: true }, live, 'b')).toEqual({ x: 0, y: 0 });
    expect(dragShift({ kind: 'pan' }, live, 'b')).toEqual({ x: 0, y: 0 });
    expect(dragShift(null, live, 'b')).toEqual({ x: 0, y: 0 });
  });
});

describe('inFlow', () => {
  const row = { style: { display: 'flex' } };
  it('is in the flow of a row or grid parent', () => {
    expect(inFlow(row, { style: {} })).toBe(true);
  });
  it('is not in the flow when the element is absolute or fixed, whatever its parent', () => {
    expect(inFlow(row, { style: { position: 'absolute' } })).toBe(false);
    expect(inFlow(row, { style: { position: 'fixed' } })).toBe(false);
  });
  it('is not in the flow of a plain parent', () => {
    expect(inFlow({ style: {} }, { style: {} })).toBe(false);
  });
});

describe('gapLabelAt', () => {
  const centre = { x: 100, y: 50 };
  it('puts the number inside the gap when it fits', () => {
    expect(gapLabelAt(centre, 'left', 60, 1)).toEqual({ x: 100, y: 50, inside: true });
  });
  it('puts the number just beside a gap too narrow for it, outside the gap', () => {
    const at = gapLabelAt(centre, 'left', 6, 1);
    expect(at.inside).toBe(false);
    expect(at.x).toBeLessThan(100);
  });
  it('uses the gap height for a gap above or below', () => {
    expect(gapLabelAt(centre, 'above', 20, 1).inside).toBe(true);
    expect(gapLabelAt(centre, 'above', 10, 1).inside).toBe(false);
  });
});
