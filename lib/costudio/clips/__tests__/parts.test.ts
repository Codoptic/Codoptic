import { describe, expect, it } from 'vitest';
import { estimateMinutes, framesForParts, makeChoicesFor, MAX_PART_SECONDS, measuredSecondsPerClip, planParts } from '../parts';

describe('the parts a shot is made in', () => {
  it('uses one clip for a shot that fits one, and equal parts of no more than one clip for a longer shot', () => {
    expect(planParts(4).count).toBe(1);
    expect(planParts(8).count).toBe(2);
    expect(planParts(8).seconds[0]).toBeCloseTo(4, 6);
    expect(planParts(20).count).toBe(5);
    for (const s of [4.9, 8, 13.7, 20]) {
      const plan = planParts(s);
      expect(Math.max(...plan.seconds)).toBeLessThanOrEqual(MAX_PART_SECONDS + 1e-9);
      expect(plan.seconds.reduce((a, b) => a + b, 0)).toBeCloseTo(s, 6);
    }
  });

  it('asks the program for the frames each part needs, at most 121', () => {
    expect(framesForParts(planParts(8))).toEqual([101, 101]);
    expect(Math.max(...framesForParts(planParts(20)))).toBeLessThanOrEqual(121);
  });
});

describe('the time a make takes', () => {
  it('uses the plain range until a clip has been made on this Mac, and the measured time after', () => {
    expect(estimateMinutes(3)).toEqual({ low: 15, high: 30 });
    expect(estimateMinutes(3, 360)).toEqual({ low: 14, high: 22 });
  });

  it('offers one clip with a slow move, or the whole shot, and only one choice for a short shot', () => {
    const long = makeChoicesFor(8);
    expect(long.map((c) => c.parts)).toEqual([1, 2]);
    expect(long[1]!.label).toBe('Fill the shot: 2 clips');
    expect(long[1]!.minutes).toEqual({ low: 10, high: 20 });
    expect(makeChoicesFor(4).map((c) => c.parts)).toEqual([1]);
  });
});

// These fail on eaa408ff, where no clip time was measured: the estimate always used the plain range.
describe('the time a clip took here', () => {
  const clip = (extra: Partial<{ kind: string; state: string; at: number; endedAt: number; parts: number }> = {}) => ({ kind: 'clip', state: 'done', at: 0, endedAt: 360_000, parts: 2, ...extra });

  it('is null until a clip has finished here', () => {
    expect(measuredSecondsPerClip([])).toBeNull();
    expect(measuredSecondsPerClip([clip({ state: 'running' }), clip({ kind: 'still' })])).toBeNull();
  });

  it('is the run time of the last finished clip, per part', () => {
    expect(measuredSecondsPerClip([clip({ endedAt: 360_000, parts: 2 })])).toBe(180);
    expect(measuredSecondsPerClip([clip({ endedAt: 100_000, parts: 1 }), clip({ endedAt: 360_000, parts: 2 })])).toBe(180);
  });

  it('uses the time the making took, not the time the job waited its turn', () => {
    expect(measuredSecondsPerClip([{ ...clip({ endedAt: 3_600_000, parts: 2 }), clipSeconds: 170 }])).toBe(170);
  });

  it('gives the estimate for the filled shot from the measured time', () => {
    const choices = makeChoicesFor(8, measuredSecondsPerClip([clip()]));
    expect(choices[1]!.minutes).toEqual({ low: 5, high: 7 });
  });
});
