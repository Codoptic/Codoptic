import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { formatShort, gridLayout, shareRound, snakeOrder, summaryLine } from '../grid';
import { gridBox, nearestCell } from '../themes/geometry';

describe('snakeOrder', () => {
  it('visits every active day once, oldest first, and eats the busiest day last', () => {
    const report = buildSampleReport({ days: 365 });
    const order = snakeOrder(report.days);
    const active = report.days.map((d, i) => ({ d, i })).filter((x) => x.d.tokens > 0);
    expect(new Set(order).size).toBe(order.length);
    expect(order.length).toBe(active.length);
    for (const i of order) expect(report.days[i]!.tokens).toBeGreaterThan(0);
    const busiest = active.reduce((best, x) => (x.d.tokens > best.d.tokens ? x : best));
    expect(order[order.length - 1]).toBe(busiest.i);
    const rest = order.slice(0, -1);
    expect(rest).toEqual([...rest].sort((a, b) => a - b));
  });

  it('is empty for an empty year and a single cell for one day', () => {
    expect(snakeOrder(buildSampleReport({ days: 365, shape: 'empty' }).days)).toEqual([]);
    const one = buildSampleReport({ days: 365, shape: 'one-day' });
    expect(snakeOrder(one.days)).toHaveLength(1);
  });
});

describe('grid layout', () => {
  it('places each day in its weekday row and a column per week', () => {
    const report = buildSampleReport({ days: 365 });
    const layout = gridLayout(report.days);
    expect(layout.cells).toHaveLength(365);
    expect(layout.cols).toBeGreaterThanOrEqual(52);
    expect(layout.cols).toBeLessThanOrEqual(54);
    for (const c of layout.cells) {
      expect(c.row).toBeGreaterThanOrEqual(0);
      expect(c.row).toBeLessThanOrEqual(6);
    }
  });

  it('keeps every drawn square at 12 px or more on a phone, showing the last months instead', () => {
    const layout = gridLayout(buildSampleReport({ days: 365 }).days);
    const box = gridBox(layout, 360, 130, true);
    expect(box.pitch).toBeGreaterThanOrEqual(12);
    expect(box.lastCol).toBe(layout.cols - 1);
    expect(box.firstCol).toBeGreaterThan(0);
  });

  it('finds the nearest visible day under a pointer and nothing off the grid', () => {
    const report = buildSampleReport({ days: 30 });
    const layout = gridLayout(report.days);
    const box = gridBox(layout, 900, 300, false);
    const target = layout.cells[10]!;
    const x = box.x0 + (target.col - box.firstCol) * box.pitch + box.pitch / 2;
    const y = box.y0 + target.row * box.pitch + box.pitch / 2;
    expect(nearestCell(layout, box, x, y)?.index).toBe(10);
    expect(nearestCell(layout, box, 1, 1)).toBeNull();
  });
});

describe('totals and shares', () => {
  it('sums each day to its total, for every kind and model', () => {
    const report = buildSampleReport({ days: 365 });
    for (const d of report.days) {
      expect(Object.values(d.byKind).reduce((s, v) => s + (v ?? 0), 0)).toBe(d.tokens);
      expect(Object.values(d.byModel).reduce((s, v) => s + v, 0)).toBe(d.tokens);
    }
    expect(report.totals.tokens).toBe(report.days.reduce((s, d) => s + d.tokens, 0));
    expect(report.totals.activeDays).toBe(report.days.filter((d) => d.tokens > 0).length);
  });

  it('rounds shares to exactly 100', () => {
    expect(shareRound([1, 1, 1])).toEqual([34, 33, 33]);
    expect(shareRound([0, 0])).toEqual([0, 0]);
    expect(shareRound([5, 3, 2]).reduce((s, v) => s + v, 0)).toBe(100);
  });

  it('quotes the same total in the summary line as the report holds', () => {
    const report = buildSampleReport({ days: 90 });
    expect(summaryLine(report, 'the last 90 days')).toContain(report.totals.tokens.toLocaleString('en-AU'));
    expect(summaryLine(buildSampleReport({ days: 7, shape: 'empty' }), 'the last 7 days')).toBe('No use in the last 7 days.');
  });

  it('builds the same fixture every time from its seed', () => {
    expect(buildSampleReport({ days: 60 })).toEqual(buildSampleReport({ days: 60 }));
  });
});

describe('short figures', () => {
  it('moves to the next unit when rounding reaches it', () => {
    expect([999, 1_000, 9_949, 9_950, 999_499, 999_500, 9_949_999, 9_950_000, 999_499_999, 999_500_000].map(formatShort))
      .toEqual(['999', '1.0k', '9.9k', '10k', '999k', '1.0M', '9.9M', '10M', '999M', '1.0B']);
  });
});
