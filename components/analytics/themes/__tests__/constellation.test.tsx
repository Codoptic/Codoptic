import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../../sample';
import { figureSize, skyLayout } from '../constellation';

/** The stage height the theme asks for, as its heightFor does: 360 wide is a phone, 1280 a desktop. */
function stageFor(width: number): { w: number; h: number; phone: boolean } {
  const phone = width <= 480;
  const h = phone ? Math.max(300, Math.min(500, width * 1.3)) : Math.max(320, Math.min(520, width * 0.36));
  return { w: width, h, phone };
}

describe('constellation layout', () => {
  for (const days of [7, 30, 90, 365]) {
    for (const width of [360, 1280]) {
      it(`places every one of ${days} days inside the stage at ${width} wide`, () => {
        const report = buildSampleReport({ days });
        const { w, h, phone } = stageFor(width);
        const sky = skyLayout(report.days, w, h, phone);
        expect(sky.stars).toHaveLength(days);
        for (const s of sky.stars) {
          expect(s.x - s.r).toBeGreaterThanOrEqual(0);
          expect(s.x + s.r).toBeLessThanOrEqual(w);
          expect(s.y - s.r).toBeGreaterThanOrEqual(0);
          expect(s.y + s.r).toBeLessThanOrEqual(h);
        }
        // Month and date labels sit inside the stage too: about 7.2 px a character at 13 px.
        for (const label of sky.labels) {
          expect(label.x + label.text.length * 7.5).toBeLessThanOrEqual(w);
          expect(label.y).toBeLessThanOrEqual(h);
        }
      });
    }
  }

  it('draws the active days in date order, joined only within a figure', () => {
    const report = buildSampleReport({ days: 90 });
    const sky = skyLayout(report.days, 1280, 461, false);
    const order = sky.order.map((i) => report.days[i]!.day);
    expect([...order].sort()).toEqual(order);
    for (const seg of sky.segments) {
      expect(sky.stars[seg.a]!.group).toBe(sky.stars[seg.b]!.group);
      expect(seg.a < seg.b).toBe(true);
    }
  });

  it('keeps the figure size per range: a few days on a short range, a week otherwise', () => {
    expect(figureSize(7)).toBe(3);
    expect(figureSize(30)).toBe(4);
    expect(figureSize(90)).toBe(0);
    expect(figureSize(365)).toBe(0);
  });

  it('sizes stars by strength, with empty days as faint dots', () => {
    const report = buildSampleReport({ days: 30 });
    const sky = skyLayout(report.days, 1280, 461, false);
    for (const s of sky.stars) {
      const active = report.days[s.index]!.tokens > 0;
      expect(s.strength > 0).toBe(active);
      if (active) expect(s.strength).toBeGreaterThanOrEqual(1);
    }
    expect(Math.max(...sky.stars.map((s) => s.strength))).toBe(4);
  });
});
