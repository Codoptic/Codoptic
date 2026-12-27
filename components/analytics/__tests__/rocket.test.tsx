import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { rocketDayAt, rocketGeo, rocketHeight, rocketStation } from '../themes/rocket';

/** Rocket Ascent: every day's station lies inside the stage at a phone's width and at a desktop's, for each range the page offers. */
const RANGES = [7, 30, 90, 365];
const SIZES: Array<{ w: number; phone: boolean; label: string }> = [
  { w: 360, phone: true, label: '360' },
  { w: 1280, phone: false, label: '1280' },
];

describe('Rocket Ascent geometry', () => {
  for (const days of RANGES) {
    for (const { w, phone, label } of SIZES) {
      it(`keeps every one of ${days} days inside the stage at ${label} wide`, () => {
        const h = rocketHeight(w, phone, false);
        const g = rocketGeo(w, h, phone, false);
        const report = buildSampleReport({ days });
        const total = report.days.reduce((s, d) => s + d.tokens, 0);
        let run = 0;
        report.days.forEach((d, i) => {
          run += d.tokens;
          const s = rocketStation(g, report.days.length, i, run, total);
          expect(s.x).toBeGreaterThanOrEqual(0);
          expect(s.x).toBeLessThanOrEqual(w);
          expect(s.y).toBeGreaterThanOrEqual(0);
          expect(s.y).toBeLessThanOrEqual(h);
        });
      });
    }
  }

  it('leaves room at the top for the rocket and its beacon', () => {
    for (const { w, phone } of SIZES) {
      const h = rocketHeight(w, phone, false);
      const g = rocketGeo(w, h, phone, false);
      // The rocket is about 96 px tall at full size; its nose sits above the top of the climb.
      expect(g.top - 96 * g.rs).toBeGreaterThanOrEqual(0);
    }
  });

  it('picks the nearest day along the stage, so every day can be picked', () => {
    const w = 1280;
    const h = rocketHeight(w, false, false);
    const g = rocketGeo(w, h, false, false);
    const n = 30;
    for (let i = 0; i < n; i++) {
      const s = rocketStation(g, n, i, 0, 1);
      expect(rocketDayAt(g, n, s.x)).toBe(i);
    }
  });

  it('fits the picker preview at its 64 px height', () => {
    const h = rocketHeight(132, true, true);
    expect(h).toBe(64);
    const g = rocketGeo(132, h, true, true);
    const s = rocketStation(g, 365, 364, 1, 1);
    expect(s.y).toBeGreaterThanOrEqual(0);
    expect(s.x).toBeLessThanOrEqual(132);
  });
});
