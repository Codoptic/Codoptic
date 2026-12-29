import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsStage } from '../AnalyticsStage';
import { buildSampleReport } from '../sample';
import type { AnalyticsTheme } from '../themes';
import { raceDayAt, raceDayCorners, raceGeo, raceHeight } from '../themes/race';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Lap Race: every day's tile lies inside the stage at a phone's width and at a desktop's, for each range the page offers. */
const RANGES = [7, 30, 90, 365];
const SIZES: Array<{ w: number; phone: boolean; label: string }> = [
  { w: 360, phone: true, label: '360' },
  { w: 1280, phone: false, label: '1280' },
];

describe('Lap Race geometry', () => {
  for (const days of RANGES) {
    for (const { w, phone, label } of SIZES) {
      it(`keeps every one of ${days} days inside the stage at ${label} wide`, () => {
        const h = raceHeight(w, phone, false);
        const g = raceGeo(w, h, phone, false);
        const n = buildSampleReport({ days }).days.length;
        for (let i = 0; i < n; i++) {
          for (const c of raceDayCorners(g, n, i)) {
            expect(c.x).toBeGreaterThanOrEqual(0);
            expect(c.x).toBeLessThanOrEqual(w);
            expect(c.y).toBeGreaterThanOrEqual(0);
            expect(c.y).toBeLessThanOrEqual(h);
          }
        }
      });
    }
  }

  it('picks the day under a point on the track, and nothing off the track', () => {
    const w = 1280;
    const h = raceHeight(w, false, false);
    const g = raceGeo(w, h, false, false);
    const n = 30;
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = raceDayCorners(g, n, i);
      const mid = { x: (a!.x + b!.x + c!.x + d!.x) / 4, y: (a!.y + b!.y + c!.y + d!.y) / 4 };
      expect(raceDayAt(g, n, mid.x, mid.y)).toBe(i);
    }
    // The grass in the middle of the infield is not a day.
    expect(raceDayAt(g, n, g.cx, g.cy)).toBeNull();
  });

  it('fits the picker preview at its 64 px height', () => {
    const w = 132;
    const h = raceHeight(w, true, true);
    expect(h).toBe(64);
    const g = raceGeo(w, h, true, true);
    for (const c of raceDayCorners(g, 365, 200)) {
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeLessThanOrEqual(h);
    }
  });

  it.each([[330, true], [1034, false]])('uses the phone layout by the room it has, not by the page it is on (%i px)', (width, expected) => {
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const seen: boolean[] = [];
    const theme = { id: 'race', name: 'Lap Race', Stage: ({ phone }: { phone: boolean }) => { seen.push(phone); return null; } } as unknown as AnalyticsTheme;
    const box = document.createElement('div');
    const root = createRoot(box);
    act(() => root.render(<AnalyticsStage report={buildSampleReport({ days: 30 })} theme={theme} dark phone={false} reduced rangeWord="in the last 30 days" />));
    expect(seen.at(-1)).toBe(expected);
    act(() => root.unmount());
    spy.mockRestore();
  });
});
