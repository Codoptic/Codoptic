import { describe, expect, it } from 'vitest';
import { appliedHunkIds, applyHunks, hunksOf, intendedAfter, isPartialApply } from '../hunkApply';

const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
const before = `${lines.join('\n')}\n`;
const after = before.replace('line 3\n', 'three\n').replace('line 30\n', 'thirty\n');

describe('hunks of one file', () => {
  it('reads which hunks are already on disk', () => {
    const hunks = hunksOf('a.txt', before, after);
    expect(hunks).toHaveLength(2);
    const onlySecond = applyHunks(before, hunks, new Set(['hunk:1']));
    expect(appliedHunkIds(before, before, hunks)).toEqual(new Set());
    expect(appliedHunkIds(before, after, hunks)).toEqual(new Set(['hunk:0', 'hunk:1']));
    expect(appliedHunkIds(before, onlySecond, hunks)).toEqual(new Set(['hunk:1']));
    expect(appliedHunkIds(before, 'someone typed this\n', hunks)).toBeNull();
    expect(isPartialApply('a.txt', before, after, onlySecond)).toBe(true);
  });

  it('leaves out a hunk that was turned down', () => {
    expect(intendedAfter('a.txt', before, after, { 'hunk:0': 'rejected' })).toBe(before.replace('line 30\n', 'thirty\n'));
    expect(intendedAfter('a.txt', before, after)).toBe(after);
  });
});
