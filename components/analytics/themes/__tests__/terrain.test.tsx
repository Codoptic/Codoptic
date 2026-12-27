import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../../sample';
import { flightRows } from '../terrain';
import { projectDay, terrainLayout, MIN_ROWS, TERRAIN_COLS } from '../terrainLayout';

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
});
