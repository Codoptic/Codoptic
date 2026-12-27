import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { isoCellPoint, layoutIso } from '../themes/iso';
import { gardenGrid } from '../themes/garden';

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
});
