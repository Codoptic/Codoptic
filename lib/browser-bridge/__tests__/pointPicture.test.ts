/** The picture's crop and the blanked private fields, as the extension works them out (pointPicture.js). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

type Picture = {
  pictureRegion: (box: { x: number; y: number; width: number; height: number }, view: { width: number; height: number }, margin?: number) => { x: number; y: number; width: number; height: number };
  blankRegions: (blanks: Array<{ x: number; y: number; width: number; height: number }>, region: { x: number; y: number }, scale: number) => Array<{ x: number; y: number; width: number; height: number }>;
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
