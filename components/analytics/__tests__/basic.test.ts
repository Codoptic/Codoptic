import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { basicBars, basicHit, basicYear, basicSentence, axisLabel, dateLabels, kindOrder, niceAxis, busiestIndex, yearSteps } from '../themes/basic';

/** Basic's picture: every day inside the stage at a phone and a desktop width, round axis numbers, and quiet edge cases. */
const RANGES = [7, 30, 90, 365];
const WIDTHS = [360, 1280];

describe('Basic fits its stage', () => {
  for (const w of WIDTHS) {
    for (const n of RANGES) {
      it(`places every one of ${n} days inside ${w} px wide, with the picture inside its height`, () => {
        const report = buildSampleReport({ days: n });
        const phone = w === 360;
        const order = kindOrder(report).kinds;
        if (n > 120) {
          const L = basicYear(report.days, w, phone);
          expect(L.cells).toHaveLength(report.days.filter((d) => d.tokens >= 0).length);
          for (const c of L.cells) {
            expect(c.x).toBeGreaterThanOrEqual(0);
            expect(c.x + c.size).toBeLessThanOrEqual(w + 0.001);
            expect(c.y + c.size).toBeLessThanOrEqual(L.height + 0.001);
          }
          return;
        }
        const L = basicBars(report, w, phone, order);
        expect(L.bars).toHaveLength(n);
        for (const b of L.bars) {
          expect(b.x).toBeGreaterThanOrEqual(L.left - 0.001);
          expect(b.x + b.w).toBeLessThanOrEqual(w + 0.001);
          for (const s of b.segs) {
            expect(s.y).toBeGreaterThanOrEqual(L.top - 0.001);
            expect(s.y + s.h).toBeLessThanOrEqual(L.top + L.plotH + 0.001);
          }
        }
      });
    }
  }
});

describe('Basic axis', () => {
  it('uses round numbers that cover the busiest day, with three or four labels', () => {
    for (const peak of [1, 999, 1_000, 6_400_000, 10_000_000, 33_000_000, 48_500_000]) {
      const a = niceAxis(peak);
      expect(a.max).toBeGreaterThanOrEqual(peak);
      expect(a.ticks.length).toBeGreaterThanOrEqual(2);
      expect(a.ticks.length).toBeLessThanOrEqual(4);
      for (const t of a.ticks) expect(t % a.step).toBe(0);
    }
  });

  it('labels 5 million and 10 million the way the brief writes them', () => {
    expect(niceAxis(9_000_000).ticks.map(axisLabel)).toEqual(['0', '5M', '10M']);
    expect(axisLabel(1_000)).toBe('1k');
  });
});

describe('Basic edge cases', () => {
  it('draws an empty range with a usable axis and no bars', () => {
    const report = buildSampleReport({ days: 30, shape: 'empty' });
    const L = basicBars(report, 1280, false, kindOrder(report).kinds);
    expect(L.bars.every((b) => b.segs.length === 0)).toBe(true);
    expect(L.avgY).toBeNull();
    expect(L.busiest).toBeNull();
    expect(basicSentence(report)).toBe('No use in the last 30 days.');
  });

  it('draws one busy day as one bar, marked as busiest and as the average', () => {
    const report = buildSampleReport({ days: 30, shape: 'one-day' });
    const L = basicBars(report, 360, true, kindOrder(report).kinds);
    const at = busiestIndex(report.days);
    expect(at).not.toBeNull();
    expect(L.bars[at!]!.segs.length).toBeGreaterThan(0);
    expect(L.busiest).toBe(at);
    expect(basicSentence(report)).toMatch(/^You used .+ tokens in 30 days, most on \d+ [A-Z][a-z]+\.$/);
  });

  it('names every seventh day for a month and the first of each month for a quarter', () => {
    const month = buildSampleReport({ days: 30 }).days;
    const weekly = dateLabels(month).filter((l) => l.text !== 'Today');
    expect(weekly.every((l) => l.index % 7 === 0)).toBe(true);
    const quarter = buildSampleReport({ days: 90 }).days;
    const months = dateLabels(quarter).filter((l) => l.text !== 'Today');
    expect(months.length).toBeGreaterThanOrEqual(2);
    expect(months.every((l) => /^[A-Z][a-z]{2}( \d{4})?$/.test(l.text))).toBe(true);
    expect(dateLabels(quarter).some((l) => l.text === 'Today')).toBe(true);
  });

  it('hit-tests a bar column by pointer, and returns null outside the plot', () => {
    const report = buildSampleReport({ days: 30 });
    const L = basicBars(report, 1280, false, kindOrder(report).kinds);
    const mid = L.left + (5.5) * L.pitch;
    expect(basicHit(L, mid, L.top + 10)).toBe(5);
    expect(basicHit(L, 2, L.top + 10)).toBeNull();
  });
});

describe('Basic: the year', () => {
  it('stands in two halves on a phone, and a touch on any day finds that day', () => {
    const { days } = buildSampleReport({ days: 365 });
    const phone = basicYear(days, 360, true);
    expect(phone.pitch).toBeGreaterThan(11);
    for (const L of [phone, basicYear(days, 1280, false)]) for (const c of L.cells) expect(basicHit(L, c.x + c.size / 2, c.y + c.size / 2)).toBe(c.index);
    // Between the halves there is no day.
    expect(basicHit(phone, phone.x0 + 5, phone.top + 7 * phone.pitch + 10)).toBeNull();
  });

  it('keeps ordinary days apart when one day is far busier', () => {
    const { days } = buildSampleReport({ days: 30 });
    const tokens = [0, 10, 20, 30, 40, 1_000_000];
    expect(yearSteps(tokens.map((value, index) => ({ ...days[index]!, tokens: value })))).toEqual([0, 1, 1, 2, 3, 4]);
  });
});
