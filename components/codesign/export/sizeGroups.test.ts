import { describe, expect, it } from 'vitest';
import { sizeGroups, sizeSplitNote } from './formats';

const boards = [
  { id: 'a', w: 1440, h: 900 },
  { id: 'b', w: 390, h: 844 },
  { id: 'c', w: 1440, h: 900 },
];

describe('boards by size', () => {
  it('groups the chosen boards by size, in the order each size appears', () => {
    expect(sizeGroups(boards, ['a', 'b', 'c'])).toEqual([['a', 'c'], ['b']]);
    expect(sizeGroups(boards, ['b'])).toEqual([['b']]);
    expect(sizeGroups(boards, ['zz'])).toEqual([]);
  });

  it('says before exporting that PDF and PowerPoint need one file per size, and says nothing for one size', () => {
    expect(sizeSplitNote('pdf', 2)).toBe('These boards are in Two sizes. Each size is a separate PDF inside one ZIP file.');
    expect(sizeSplitNote('pptx', 2)).toContain('PowerPoint keeps one slide size per file');
    expect(sizeSplitNote('pdf', 1)).toBeNull();
    expect(sizeSplitNote('png', 3)).toBeNull();
  });
});
