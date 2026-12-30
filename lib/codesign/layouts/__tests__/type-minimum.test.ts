import { describe, expect, it } from 'vitest';
import { SCALES, SIZES } from '../scale';

/** Minimums from the review, given at 1920 wide where stated and converted to each board's own width. */
describe('type minimums', () => {
  it('slide body is at least 32 px at 1920 wide, which is 21.3 px at 1280', () => {
    expect(SCALES.slide.body.size).toBeGreaterThanOrEqual(32 * (SIZES.slide.w / 1920));
    expect(SCALES.slide.small.size).toBeGreaterThanOrEqual(32 * (SIZES.slide.w / 1920));
  });

  it('slide labels are at least 24 px at 1920 wide', () => {
    expect(SCALES.slide.label.size).toBeGreaterThanOrEqual(24 * (SIZES.slide.w / 1920));
  });

  it('web body is at least 17 px at 1440 wide', () => {
    expect(SCALES.web.body.size).toBeGreaterThanOrEqual(17);
  });

  it('phone body is at least 16 px', () => {
    expect(SCALES.phone.body.size).toBeGreaterThanOrEqual(16);
  });
});
