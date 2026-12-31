import { describe, expect, it } from 'vitest';
import { insertionLine, LINE } from './insertion';

const row = [
  { x: 0, y: 10, w: 100, h: 40 },
  { x: 120, y: 10, w: 100, h: 40 },
];

describe('insertionLine', () => {
  it('draws a vertical line before the sibling in a row', () => {
    expect(insertionLine(row, 1, true)).toEqual({ x: 120 - LINE / 2, y: 10, w: LINE, h: 40 });
  });

  it('draws it after the last sibling when inserting at the end of a row', () => {
    expect(insertionLine(row, 2, true)).toEqual({ x: 220 - LINE / 2, y: 10, w: LINE, h: 40 });
  });

  it('draws a horizontal line in a column', () => {
    const col = [
      { x: 0, y: 0, w: 80, h: 30 },
      { x: 0, y: 50, w: 80, h: 30 },
    ];
    expect(insertionLine(col, 0, false)).toEqual({ x: 0, y: 0 - LINE / 2, w: 80, h: LINE });
    expect(insertionLine(col, 2, false)).toEqual({ x: 0, y: 80 - LINE / 2, w: 80, h: LINE });
  });

  it('returns nothing when there is no sibling to sit beside', () => {
    expect(insertionLine([], 0, true)).toBeNull();
  });

  it('clamps an index outside the range', () => {
    expect(insertionLine(row, -5, true)).toEqual(insertionLine(row, 0, true));
    expect(insertionLine(row, 99, true)).toEqual(insertionLine(row, 2, true));
  });
});
