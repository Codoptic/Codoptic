import { describe, expect, it } from 'vitest';
import { fillLayout } from '../fill';
import type { DesignElement } from '../../types';

/** Invented table: rows of an invented item and an invented amount. */
function table(rows: number) {
  return { title: 'Costs (invented)', table: { columns: ['Item', 'Cost'], rows: Array.from({ length: rows }, (_, i) => [`Item ${i + 1}`, `$${(i + 1) * 100}`]) }, source: '' };
}

/** Points of the first body cell of a table (a 0.75 pt per px slide). */
function bodyPt(el: DesignElement): number | undefined {
  if (el.tag === 'td') {
    const px = parseFloat(String(el.style['font-size'] ?? ''));
    return Number.isFinite(px) ? px * 0.75 : undefined;
  }
  for (const c of el.children) {
    if ('tag' in c) {
      const hit = bodyPt(c as DesignElement);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

const RANGES: Array<[number, number, number]> = [
  // Rows, least points, most points: up to 6 rows at 16 to 18 pt, 7 to 8 at 14 pt, 9 and more at 12 pt.
  [4, 16, 18], [5, 16, 18], [6, 16, 18], [7, 14, 14], [8, 14, 14], [9, 12, 12], [10, 12, 12],
];

describe('table text is as large as the room allows', () => {
  for (const [rows, least, most] of RANGES) {
    it(`sets ${rows} rows between ${least} and ${most} pt`, () => {
      const res = fillLayout('slide-table', { theme: "paper-serif", size: 'slide', content: table(rows) });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const pt = bodyPt(res.root) === undefined ? undefined : Math.round(bodyPt(res.root)! * 100) / 100;
      expect(pt).toBeDefined();
      expect(pt!).toBeGreaterThanOrEqual(least);
      expect(pt!).toBeLessThanOrEqual(most);
    });
  }
});
