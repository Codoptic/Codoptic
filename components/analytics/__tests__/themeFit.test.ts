import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { isoCellPoint, isoTile, layoutIso } from '../themes/iso';
import { GARDEN_MONTH_GAP, GARDEN_MONTH_PX, gardenGrid, gardenMonthMarks } from '../themes/garden';

/** Every day of a range must lie inside the stage, at a phone width and at a desktop width, for the two drawn themes. */
const RANGES = [7, 30, 90, 365];
const WIDTHS = [360, 1280];

describe('Isometric Skyline fits its stage', () => {
  for (const w of WIDTHS) {
    for (const n of RANGES) {
      it(`places every one of ${n} days inside ${w} px wide, with its tower not cut off at the top`, () => {
        const days = buildSampleReport({ days: n }).days;
        const phone = w === 360;
        const L = layoutIso(days, w, phone);
        expect(L.height).toBeGreaterThan(0);
        for (const cell of L.cells) {
          const p = isoCellPoint(L, cell);
          expect(p.x - L.tw / 2).toBeGreaterThanOrEqual(0);
          expect(p.x + L.tw / 2).toBeLessThanOrEqual(w);
          // The tallest tower and its aerial rise above the tile; that room is reserved at the top.
          expect(p.y - L.towerMax).toBeGreaterThanOrEqual(0);
          expect(p.y + L.th / 2).toBeLessThanOrEqual(L.height);
        }
      });
    }
  }
});

describe('Pixel Garden fits its stage', () => {
  for (const w of WIDTHS) {
    for (const n of RANGES) {
      it(`lays out ${n} days in ${w} px wide, with every plot inside the stage`, () => {
        const days = buildSampleReport({ days: n }).days;
        const g = gardenGrid(days, w);
        expect(g.lp).toBeGreaterThanOrEqual(1);
        expect(g.gw * g.lp).toBeLessThanOrEqual(w);
        expect(g.cols * g.cw).toBeLessThanOrEqual(g.gw);
        expect(g.cols * g.rows).toBeGreaterThanOrEqual(n);
        // Every day has a plot on the grid.
        const last = n - 1;
        expect(Math.floor(last / g.cols)).toBeLessThan(g.rows);
      });
    }
  }

  it('names each month at its first day', () => {
    const days = buildSampleReport({ days: 90 }).days;
    const marks = gardenMonthMarks(days);
    expect(marks.length).toBeGreaterThan(1);
    expect(marks[0]!.index).toBe(0);
    expect(new Set(marks.map((mark) => mark.label)).size).toBe(marks.length);
    for (const mark of marks.slice(1)) expect(days[mark.index]!.day.slice(8, 10)).toBe('01');
  });

  it('writes garden month names at 13 px, with room for June, July and Sept', () => {
    expect(GARDEN_MONTH_PX).toBe(13);
    expect(GARDEN_MONTH_GAP).toBeGreaterThanOrEqual(36);
    const labels = gardenMonthMarks(buildSampleReport({ days: 365 }).days).map((mark) => mark.label);
    // Node's locale data differs between releases: June or Jun, July or Jul, Sept or Sep.
    for (const month of [/^June?$/, /^July?$/, /^Sept?$/]) expect(labels).toContainEqual(expect.stringMatching(month));
  });
});

describe('Isometric Skyline folds a year into four districts', () => {
  it('lays a year out as a 2 by 2 city with an avenue between districts, each about fourteen weeks wide', () => {
    const days = buildSampleReport({ days: 365 }).days;
    const L = layoutIso(days, 1280, false);
    expect(L.dCols).toBe(2);
    expect(L.dRows).toBe(2);
    expect(L.perD).toBeGreaterThanOrEqual(13);
    expect(L.perD).toBeLessThanOrEqual(14);
    // Every day lands on a tile of its own, inside the city's extent.
    const seen = new Set<string>();
    for (const c of L.cells) {
      const t = isoTile(L, c.col, c.row);
      expect(t.u).toBeGreaterThanOrEqual(0);
      expect(t.u).toBeLessThan(L.U);
      expect(t.v).toBeGreaterThanOrEqual(0);
      expect(t.v).toBeLessThan(L.V);
      const key = `${t.u},${t.v}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    // The avenue is empty: no day falls on the column between the two districts.
    for (const c of L.cells) {
      const t = isoTile(L, c.col, c.row);
      expect(t.u % (L.perD + 2)).toBeLessThan(L.perD);
    }
  });

  it('keeps a single block for a 90-day range', () => {
    const L = layoutIso(buildSampleReport({ days: 90 }).days, 1280, false);
    expect(L.dCols).toBe(1);
    expect(L.dRows).toBe(1);
  });
});

describe('Pixel Garden plots for a 30-day range', () => {
  it('lays ten plots across in three rows, with plants at least 40 px tall on the desktop', () => {
    const days = buildSampleReport({ days: 30 }).days;
    const g = gardenGrid(days, 1280);
    expect(g.cols).toBe(10);
    expect(g.rows).toBe(3);
    // A plant is 14 logical pixels tall: at least 40 CSS px.
    expect(g.lp * 14).toBeGreaterThanOrEqual(40);
  });
});
