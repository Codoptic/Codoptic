import { describe, expect, it } from 'vitest';
import { compareExamples, holm, type ExampleRuns } from '../verdict';
import { fingerprintOf } from '../fingerprint';
import { fisherTwoSided, wilsonInterval } from '../stats';

const runs = (pass: number, total: number): boolean[] => Array.from({ length: total }, (_, index) => index < pass);
const one = (baseline: boolean[], candidate: boolean[]): ExampleRuns[] => [{ id: 'e1', label: 'Example one', baseline, candidate, judged: false }];

describe('verdict: worked cases', () => {
  it('3 of 3 against 2 of 3 is "can\'t tell", and says it is not proven', () => {
    const v = compareExamples(one(runs(2, 3), runs(3, 3)));
    expect(v.overall).toBe("can't tell");
    expect(v.notProven).toMatch(/^Not proven/);
  });

  it('9 of 9 against 2 of 9 is "better", and the run count is not a reason to say not proven', () => {
    const v = compareExamples(one(runs(2, 9), runs(9, 9)));
    expect(v.overall).toBe('better');
    expect(v.notProven).toBeNull();
    expect(v.examples[0]?.status).toBe('better');
  });

  it('a clean 5 of 5 against 0 of 5 is proven, with the default run count', () => {
    expect(compareExamples(one(runs(0, 5), runs(5, 5))).overall).toBe('better');
  });

  it('the same pass rate is "can\'t tell", never "better"', () => {
    expect(compareExamples(one(runs(4, 9), runs(4, 9))).overall).toBe("can't tell");
  });

  it('2 of 2 against 0 of 2 is not called "same": the difference is not proven yet, so the row says not enough runs', () => {
    const v = compareExamples(one(runs(2, 2), runs(0, 2)));
    expect(v.examples[0]?.status).toBe('not enough runs');
    expect(v.examples[0]?.status).not.toBe('same');
    expect(v.overall).toBe("can't tell");
  });

  it('the same rate on both sides is "same", and only then', () => {
    expect(compareExamples(one(runs(2, 2), runs(2, 2))).examples[0]?.status).toBe('same');
  });

  it('a worse version is "worse" on a clean split', () => {
    expect(compareExamples(one(runs(9, 9), runs(0, 9))).overall).toBe('worse');
  });

  it('one example better and another worse is "can\'t tell", and says it got better on some and worse on others', () => {
    const v = compareExamples([
      { id: 'a', label: 'A', baseline: runs(0, 9), candidate: runs(9, 9), judged: false },
      { id: 'b', label: 'B', baseline: runs(9, 9), candidate: runs(0, 9), judged: false },
    ]);
    expect(v.overall).toBe("can't tell");
    expect(v.headline).toMatch(/some examples and worse on others/);
  });

  it('a judge-scored example is never "proven" on its own', () => {
    const v = compareExamples([{ id: 'a', label: 'A', baseline: runs(0, 9), candidate: runs(9, 9), judged: true }]);
    expect(v.notProven).toMatch(/judge model/);
  });

  it('two identical versions say "same text", not a comparison', () => {
    const v = compareExamples(one(runs(0, 5), runs(5, 5)), { baseline: 'a', candidate: 'a' });
    expect(v.overall).toBe('same text');
  });

  it('no counted runs is "not run", never a fail', () => {
    const v = compareExamples(one([], []));
    expect(v.overall).toBe('not run');
    expect(v.headline).toMatch(/no model answered/);
  });

  it('one example with no counted run on one side is "not enough runs" and cannot make a verdict by itself', () => {
    const v = compareExamples(one(runs(0, 5), []));
    expect(v.examples[0]?.status).toBe('not enough runs');
  });
});

describe('holm and the statistics', () => {
  it('adjusts p-values upward and never above 1, in rank order', () => {
    const adjusted = holm([0.01, 0.04, 0.03]);
    expect(adjusted[0]).toBeCloseTo(0.03, 10);
    expect(adjusted[2]).toBeCloseTo(0.06, 10);
    expect(adjusted[1]).toBeCloseTo(0.06, 10);
    expect(Math.max(...holm([0.9, 0.95]))).toBeLessThanOrEqual(1);
  });

  it('Fisher exact is symmetric and 1 for identical rates', () => {
    expect(fisherTwoSided(3, 3, 2, 3)).toBeCloseTo(fisherTwoSided(2, 3, 3, 3), 10);
    expect(fisherTwoSided(4, 9, 4, 9)).toBe(1);
  });

  it('Wilson intervals stay inside 0 and 1 and are not zero-width at the ends', () => {
    const [low, high] = wilsonInterval(9, 9)!;
    expect(high).toBeLessThanOrEqual(1);
    expect(low).toBeGreaterThan(0.6);
    expect(wilsonInterval(0, 5)![0]).toBe(0);
    expect(wilsonInterval(0, 0)).toBeNull();
  });
});

describe('fingerprint', () => {
  it('one changed character gives a new fingerprint', () => {
    expect(fingerprintOf('Reply in short sentences.')).not.toBe(fingerprintOf('Reply in short sentence.'));
    expect(fingerprintOf('same')).toBe(fingerprintOf('same'));
  });
});

describe('the headline names the runs the person can check', () => {
  it('10 of 25 before and 23 of 25 after, over five examples, reads as run counts', () => {
    const ex = (id: string, base: number, cand: number): ExampleRuns => ({ id, label: id, baseline: runs(base, 5), candidate: runs(cand, 5), judged: false });
    const v = compareExamples([ex('a', 2, 5), ex('b', 2, 5), ex('c', 2, 5), ex('d', 2, 4), ex('e', 2, 4)]);
    expect(v.headline).toMatch(/^Better: 23 of 25 runs passed, 10 of 25 before\./);
    expect(v.headline).not.toMatch(/examples improved/);
  });
});

describe('V1-E5 point 4: the "Not proven" line says the counts as they are', () => {
  it('equal counts on both sides say "N runs each at most"', () => {
    const v = compareExamples(one(runs(2, 4), runs(3, 4)));
    expect(v.notProven).toBe('Not proven: 4 runs each at most. A gap this size can be chance.');
  });

  it('different counts on the two sides do not say "each": they give the count of each side', () => {
    const v = compareExamples(one(runs(2, 4), runs(3, 2)));
    expect(v.notProven).not.toMatch(/runs each/);
    expect(v.notProven).toMatch(/^Not proven: 4 runs before and 2 runs after at most/);
    expect(v.notProven).toMatch(/fewer than 4 runs on one side/);
  });
});
