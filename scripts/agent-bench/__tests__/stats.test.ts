import { describe, expect, it } from 'vitest';
import { compareOutcomes, fisherTwoSided, median, range, repeatsForClearSplit } from '../stats';

describe('fisherTwoSided', () => {
  it('gives the exact two-sided p for a clean split of three against three', () => {
    // Choose 3 of 6 is 20, and both extreme splits are 1 in 20: p = 2/20.
    expect(fisherTwoSided(3, 3, 0, 3)).toBeCloseTo(0.1, 10);
  });

  it('gives 2/70 for a clean split of four against four', () => {
    expect(fisherTwoSided(4, 4, 0, 4)).toBeCloseTo(2 / 70, 10);
  });

  it('is 1 when the two labels look the same', () => {
    expect(fisherTwoSided(2, 4, 2, 4)).toBeCloseTo(1, 10);
  });
});

describe('repeatsForClearSplit', () => {
  it('needs four repeats per label for a clean split to reach 0.05, and three is not enough', () => {
    expect(repeatsForClearSplit()).toBe(4);
    expect(fisherTwoSided(3, 3, 0, 3)).toBeGreaterThan(0.05);
  });
});

describe('median and range', () => {
  it('takes the middle value, or the mean of the two middle values', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('gives the lowest and highest value, and nothing for an empty list', () => {
    expect(range([7, 2, 9])).toEqual([2, 9]);
    expect(range([])).toBeNull();
  });
});

describe('compareOutcomes', () => {
  it('says worse only when the split is significant', () => {
    const baseline = [true, true, true, true];
    const candidate = [false, false, false, false];
    const result = compareOutcomes(baseline, candidate);
    expect(result.verdict).toBe('worse');
    expect(result.p).toBeCloseTo(2 / 70, 10);
  });

  it('says better when the candidate passes and the baseline fails', () => {
    expect(compareOutcomes([false, false, false, false], [true, true, true, true]).verdict).toBe('better');
  });

  it("says can't tell for three repeats against three, and says how many repeats it would need", () => {
    const result = compareOutcomes([true, true, true], [false, false, false]);
    expect(result.verdict).toBe("can't tell");
    expect(result.note).toContain('A clean split needs at least 4 repeats per label to reach p ≤ 0.05');
  });

  it("says can't tell when either side has no counted attempts", () => {
    expect(compareOutcomes([], [true]).verdict).toBe("can't tell");
  });
});
