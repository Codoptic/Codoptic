import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../../sample';
import { flightRows } from '../terrain';
import { cameraZ, firstActiveScroll, projectDay, restScroll, terrainLayout, terrainMonthMarks, MIN_ROWS, TERRAIN_COLS } from '../terrainLayout';
import type { UsageDay } from '@/lib/analytics/types';

/** The stage height the theme asks for, as its heightFor does: 360 wide is a phone, 1280 a desktop. */
function stageFor(width: number): { w: number; h: number } {
  const phone = width <= 480;
  const h = phone ? Math.max(300, Math.min(460, width * 1.1)) : Math.max(330, Math.min(500, width * 0.42));
  return { w: width, h };
}

describe('terrain layout', () => {
  for (const days of [7, 30, 90, 365]) {
    for (const width of [360, 1280]) {
      it(`shows every one of ${days} days on the 2D stage at ${width} wide, inside its bounds`, () => {
        const report = buildSampleReport({ days });
        const layout = terrainLayout(report.days);
        const { w, h } = stageFor(width);
        // A day has a cell on the land, once each.
        const placed = Array.from(layout.dayAt).filter((d) => d >= 0);
        expect(placed.sort((a, b) => a - b)).toEqual(report.days.map((_, i) => i));
        expect(layout.rows).toBeGreaterThanOrEqual(MIN_ROWS);
        // At rest (no flight) each day's ridge top is within the stage.
        report.days.forEach((_, i) => {
          const at = projectDay(layout, i, w, h, 0);
          expect(at).not.toBeNull();
          expect(at!.x).toBeGreaterThanOrEqual(0);
          expect(at!.x).toBeLessThanOrEqual(w);
          expect(at!.y).toBeGreaterThanOrEqual(0);
          expect(at!.y).toBeLessThanOrEqual(h);
        });
      });
    }
  }

  it('folds weekdays into seven columns and weeks into rows, centring a short range', () => {
    const report = buildSampleReport({ days: 7 });
    const layout = terrainLayout(report.days);
    expect(TERRAIN_COLS).toBe(7);
    const rowsUsed = new Set(Array.from(layout.dayAt).map((d, k) => (d >= 0 ? Math.floor(k / TERRAIN_COLS) : -1)).filter((r) => r >= 0));
    expect(rowsUsed.size).toBeLessThanOrEqual(2);
    const first = Math.min(...rowsUsed);
    expect(first).toBeGreaterThan(0);
  });

  it('flies out and back over the same rows, never past the land', () => {
    const rows = 53;
    const samples = Array.from({ length: 141 }, (_, i) => flightRows(rows, i));
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...samples)).toBeLessThanOrEqual(rows - 4 + 1e-9);
    expect(flightRows(rows, 0)).toBeCloseTo(flightRows(rows, 70), 6);
  });

  it('opens the flight on the first week with use, and rests the camera over the busiest week', () => {
    const days: UsageDay[] = Array.from({ length: 70 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      tokens: i >= 50 ? 1000 + i : 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      replies: i >= 50 ? 1 : 0,
      toolCalls: 0,
      runs: 0,
      usd: 0,
      byKind: {},
      byModel: {},
      byAgent: {},
    }));
    const layout = terrainLayout(days);
    const start = firstActiveScroll(layout);
    expect(start).toBeGreaterThan(4);
    expect(flightRows(layout.rows, 0, start)).toBe(start);
    expect(cameraZ(restScroll(layout))).toBeLessThan(cameraZ(0));
  });

  it('names each month at the week of its first day', () => {
    const days = buildSampleReport({ days: 365 }).days;
    const layout = terrainLayout(days);
    const marks = terrainMonthMarks(days, layout);
    expect(marks.length).toBeGreaterThan(1);
    expect(marks[0]!.dayIndex).toBe(0);
    expect(marks.every((mark) => mark.label.length >= 3)).toBe(true);
    expect(new Set(marks.map((mark) => days[mark.dayIndex]!.day.slice(0, 7))).size).toBe(marks.length);
    for (const mark of marks.slice(1)) expect(days[mark.dayIndex]!.day.slice(8, 10)).toBe('01');
    for (const mark of marks) {
      expect(mark.row).toBeGreaterThanOrEqual(0);
      expect(mark.row).toBeLessThan(layout.rows);
    }
  });
});
