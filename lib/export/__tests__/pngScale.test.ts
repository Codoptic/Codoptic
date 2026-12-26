import { describe, expect, it } from 'vitest';
import { pngScaleFor } from '../png';

describe('pngScaleFor', () => {
  it('keeps the requested scale for an ordinary diagram', () => {
    expect(pngScaleFor(1200, 800, 2)).toBe(2);
  });

  it('shrinks the scale so a huge diagram stays under the canvas limits', () => {
    const scale = pngScaleFor(20000, 9000, 4);
    expect(Math.ceil(20000 * scale)).toBeLessThanOrEqual(16384);
    expect(Math.ceil(20000 * scale) * Math.ceil(9000 * scale)).toBeLessThanOrEqual(100_000_000 * 1.01); // rounding each side up adds a few pixels
    expect(scale).toBeGreaterThan(0);
  });
});
