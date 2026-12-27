import { describe, expect, it } from 'vitest';
import { buildSampleReport } from '../sample';
import { layoutBoard, pathCell, stepCentre, cellCentre, type BoardLayout } from '../themes/layout';

const RANGES = [7, 30, 90, 365];
const WIDTHS = [360, 1280];

function fixture(days: number) {
  return buildSampleReport({ days, shape: 'year' }).days;
}

/** Every day's cell, as its centre on the stage. */
function dayCentres(l: BoardLayout) {
  const out: { x: number; y: number; day: number }[] = [];
  const b = l.board;
  for (let row = 0; row < b.rows; row++) {
    for (let col = 0; col < b.cols; col++) {
      const day = b.dayAt[row * b.cols + col] ?? -1;
      if (day < 0) continue;
      out.push({ ...cellCentre(l, col, row), day });
    }
  }
  return out;
}

describe('snake board layout', () => {
  for (const days of RANGES) {
    for (const width of WIDTHS) {
      it(`keeps every day of a ${days}-day range inside a ${width} px stage, with its square whole`, () => {
        const l = layoutBoard(fixture(days), width, width < 500);
        const halfX = (l.pitchX * l.fill) / 2;
        const halfY = (l.pitchY * l.fill) / 2;
        const centres = dayCentres(l);
        expect(centres.length).toBe(fixture(days).length);
        for (const c of centres) {
          expect(c.x - halfX).toBeGreaterThanOrEqual(0);
          expect(c.x + halfX).toBeLessThanOrEqual(width);
          expect(c.y - halfY).toBeGreaterThanOrEqual(0);
          expect(c.y + halfY).toBeLessThanOrEqual(l.height);
        }
      });

      it(`fills most of a ${width} px stage for a ${days}-day range`, () => {
        const l = layoutBoard(fixture(days), width, width < 500);
        const xs = dayCentres(l).map((c) => c.x);
        const span = Math.max(...xs) - Math.min(...xs) + l.pitchX;
        expect(span).toBeGreaterThan(width * 0.7);
      });
    }
  }

  it('lays a short range out as rows of days, and a year as a calendar of weeks', () => {
    expect(layoutBoard(fixture(7), 1280, false).board.kind).toBe('rows');
    expect(layoutBoard(fixture(90), 1280, false).board.kind).toBe('rows');
    expect(layoutBoard(fixture(365), 1280, false).board.kind).toBe('calendar');
  });
});

describe('snake path', () => {
  for (const days of RANGES) {
    for (const width of WIDTHS) {
      it(`moves only to a neighbouring cell at every step (${days} days, ${width} px)`, () => {
        const b = layoutBoard(fixture(days), width, width < 500).board;
        const n = b.cols * b.rows;
        for (let s = 0; s + 1 < n; s++) {
          const a = pathCell(b, s);
          const c = pathCell(b, s + 1);
          const dist = Math.abs((a % b.cols) - (c % b.cols)) + Math.abs(Math.floor(a / b.cols) - Math.floor(c / b.cols));
          expect(dist).toBe(1);
        }
      });

      it(`visits every active day exactly once (${days} days, ${width} px)`, () => {
        const report = fixture(days);
        const b = layoutBoard(report, width, width < 500).board;
        const n = b.cols * b.rows;
        const seenCells = new Set<number>();
        const eaten = new Map<number, number>();
        for (let s = 0; s < n; s++) {
          const cell = pathCell(b, s);
          seenCells.add(cell);
          const day = b.dayAt[cell] ?? -1;
          if (day >= 0 && report[day]!.tokens > 0) eaten.set(day, (eaten.get(day) ?? 0) + 1);
        }
        expect(seenCells.size).toBe(n);
        const active = report.filter((d) => d.tokens > 0).length;
        expect(eaten.size).toBe(active);
        for (const count of eaten.values()) expect(count).toBe(1);
      });
    }
  }

  it('gives the head a finite point on the stage at every step', () => {
    const l = layoutBoard(fixture(365), 1280, false);
    const n = l.board.cols * l.board.rows;
    for (let s = 0; s < n; s += 17) {
      const p = stepCentre(l, s);
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });
});
