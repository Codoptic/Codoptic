import { describe, expect, it } from 'vitest';
import { decideKeep, mannWhitneySmaller, median } from '../keepRule';

describe('median', () => {
  it('takes the middle value, or the mean of the two middle values', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('mannWhitneySmaller', () => {
  it('is exact for a clean split of two and two: 1 of 6 arrangements', () => {
    // first = [1, 2] and second = [3, 4]: every first value is smaller. Only one of the six ways to place them gives that.
    expect(mannWhitneySmaller([1, 2], [3, 4])).toBeCloseTo(1 / 6, 10);
  });

  it('is about one half when the two samples are the same', () => {
    expect(mannWhitneySmaller([1, 2, 3, 4], [1, 2, 3, 4])).toBeGreaterThan(0.4);
  });

  it('uses a tie-aware approximation when values repeat, and stays a probability', () => {
    const p = mannWhitneySmaller([5, 5, 5, 5, 5, 5], [7, 7, 7, 7, 7, 7]);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(0.01);
  });
});

describe('decideKeep', () => {
  it('keeps a clear gain with a spread smaller than the gain', () => {
    // Ten runs a side: a clean split of five against five has p = 0.004, above the 0.001 default.
    const best = [212, 210, 214, 211, 213, 212, 210, 214, 211, 213];
    const trial = [150, 151, 149, 150, 152, 150, 151, 149, 150, 152];
    const d = decideKeep({ best, trial, direction: 'lower' });
    expect(d.verdict).toBe('keep');
    expect(d.gain).toBeCloseTo(212 - 150, 6);
    expect(d.p).toBeLessThanOrEqual(0.001);
    expect(d.reason).toMatch(/Better/);
  });

  it('keeps any improvement when every run gives the same number (bytes, a count)', () => {
    const d = decideKeep({ best: [900, 900, 900], trial: [899, 899, 899], direction: 'lower' });
    expect(d.verdict).toBe('keep');
    expect(d.reason).toMatch(/Every run/);
  });

  it('discards a change with the same number', () => {
    expect(decideKeep({ best: [50, 50], trial: [50, 50], direction: 'lower' }).verdict).toBe('discard');
  });

  it('keeps a real gain although one run was slow on each side (a busy computer)', () => {
    const best = [700, 705, 710, 712, 715, 718, 720, 722, 725, 870];
    const trial = [615, 618, 620, 621, 622, 624, 625, 628, 630, 690];
    const d = decideKeep({ best, trial, direction: 'lower', final: true });
    expect(d.verdict).toBe('keep');
    expect(d.reason).toContain('p below 0.001');
  });

  it('does not keep a gain that is smaller than the noise (the spread guards it)', () => {
    // Medians differ by 3, but the runs range over 20: noise, not a gain.
    const best = [100, 110, 90, 105, 95];
    const trial = [97, 107, 87, 102, 92];
    const d = decideKeep({ best, trial, direction: 'lower' });
    expect(d.verdict).not.toBe('keep');
  });

  it('asks for more runs when the first runs do not decide yet', () => {
    const d = decideKeep({ best: [10, 12, 11], trial: [9, 13, 10], direction: 'lower' });
    expect(d.verdict).toBe('more');
  });

  it('discards an undecided comparison when it is the final look', () => {
    const d = decideKeep({ best: [10, 12, 11], trial: [9, 13, 10], direction: 'lower', final: true });
    expect(d.verdict).toBe('discard');
    expect(d.reason).toMatch(/Not proven/);
  });

  it('discards a change that is clearly worse', () => {
    const best = [100, 101, 99, 100, 102, 98, 100, 101, 99, 100];
    const trial = [140, 141, 139, 142, 140, 138, 140, 141, 139, 142];
    expect(decideKeep({ best, trial, direction: 'lower' }).verdict).toBe('discard');
  });

  it('reads higher-is-better measures the other way round', () => {
    const best = [50, 51, 49, 50, 52, 50, 51, 49, 50, 52];
    const trial = [80, 81, 79, 82, 80, 80, 81, 79, 82, 80];
    const d = decideKeep({ best, trial, direction: 'higher' });
    expect(d.verdict).toBe('keep');
    expect(d.gain).toBeGreaterThan(0);
  });

  it('refuses empty or non-finite runs instead of guessing', () => {
    expect(() => decideKeep({ best: [], trial: [1], direction: 'lower' })).toThrow();
    expect(() => decideKeep({ best: [1], trial: [Number.NaN], direction: 'lower' })).toThrow();
  });
});
