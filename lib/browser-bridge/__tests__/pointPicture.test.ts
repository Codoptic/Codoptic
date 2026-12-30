/** The picture's crop and the blanked private fields, as the extension works them out (pointPicture.js). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

type Picture = {
  pictureRegion: (box: { x: number; y: number; width: number; height: number }, view: { width: number; height: number }, margin?: number) => { x: number; y: number; width: number; height: number };
  blankRegions: (blanks: Array<{ x: number; y: number; width: number; height: number }>, region: { x: number; y: number }, scale: number) => Array<{ x: number; y: number; width: number; height: number }>;
  offsetOf: (steps: Array<{ left: number; top: number }>) => { x: number; y: number };
  toTopBox: (box: { x: number; y: number; width: number; height: number }, steps: Array<{ left: number; top: number }>) => { x: number; y: number; width: number; height: number };
  cutIn: (region: { x: number; y: number; width: number; height: number }, view: { width: number; height: number }, captured: { width: number; height: number }) => { x: number; y: number; w: number; h: number; sx: number; sy: number };
};
let Q: Picture;

beforeAll(() => {
  vm.runInThisContext(readFileSync(path.join(process.cwd(), 'extensions/browser/pointPicture.js'), 'utf8'));
  Q = (globalThis as unknown as { CodopticPicture: Picture }).CodopticPicture;
});

describe('the picture region', () => {
  it('covers the element with a margin, kept inside the page', () => {
    expect(Q.pictureRegion({ x: 10, y: 10, width: 100, height: 40 }, { width: 1000, height: 800 }, 24)).toEqual({ x: 0, y: 0, width: 134, height: 74 });
  });

  it('is clipped at the far edges too', () => {
    expect(Q.pictureRegion({ x: 950, y: 780, width: 100, height: 40 }, { width: 1000, height: 800 }, 24)).toEqual({ x: 926, y: 756, width: 74, height: 44 });
  });
});

describe('blanking private fields', () => {
  it('moves each blank into picture pixels, relative to the region and scaled by the device', () => {
    const region = { x: 100, y: 50, width: 200, height: 80 };
    expect(Q.blankRegions([{ x: 110, y: 60, width: 40, height: 10 }], region, 2)).toEqual([{ x: 20, y: 20, width: 80, height: 20 }]);
  });
});

describe('cutting the captured picture', () => {
  // The browser captures the visible page at its device pixel ratio: 1 or 2 here. The cut is in the capture's own pixels.
  const view = { width: 1000, height: 700 };
  const box = { x: 960, y: 640, width: 60, height: 80 };

  for (const dpr of [1, 2]) {
    it(`cuts at the element's place at device pixel ratio ${dpr}, clipped to the window's right and bottom edges`, () => {
      const captured = { width: view.width * dpr, height: view.height * dpr };
      const region = Q.pictureRegion(box, view);
      const cut = Q.cutIn(region, view, captured);
      expect(cut).toMatchObject({ sx: dpr, sy: dpr });
      expect(cut.x).toBe(936 * dpr);
      expect(cut.y).toBe(616 * dpr);
      expect(cut.x + cut.w).toBeLessThanOrEqual(captured.width);
      expect(cut.y + cut.h).toBeLessThanOrEqual(captured.height);
      expect(cut.w).toBe(64 * dpr);
      expect(cut.h).toBe(84 * dpr);
    });
  }

  it('uses each axis own scale, so a capture that is not exactly the device ratio is still cut where the element is', () => {
    const captured = { width: 2000, height: 1401 };
    const cut = Q.cutIn(Q.pictureRegion({ x: 100, y: 100, width: 50, height: 50 }, view), view, captured);
    expect(cut.sx).toBe(2);
    expect(cut.sy).toBeCloseTo(2.001, 3);
    expect(cut.x).toBe(152);
    expect(cut.y).toBe(152);
  });

  it('keeps a pick that starts at the very top-left corner inside the capture', () => {
    const cut = Q.cutIn(Q.pictureRegion({ x: 0, y: 0, width: 10, height: 10 }, view), view, { width: 2000, height: 1400 });
    expect(cut).toMatchObject({ x: 0, y: 0, w: 68, h: 68 });
  });
});

describe('a pick inside a frame of the same site', () => {
  it('moves the box to the top window, by each frame the element sits in', () => {
    expect(Q.offsetOf([])).toEqual({ x: 0, y: 0 });
    expect(Q.offsetOf([{ left: 100, top: 50 }])).toEqual({ x: 100, y: 50 });
    expect(Q.offsetOf([{ left: 20, top: 10 }, { left: 100, top: 50 }])).toEqual({ x: 120, y: 60 });
  });

  it('gives the box in the top window, where the picture is taken', () => {
    expect(Q.toTopBox({ x: 5, y: 6, width: 30, height: 40 }, [{ left: 100, top: 50 }])).toEqual({ x: 105, y: 56, width: 30, height: 40 });
  });
});
