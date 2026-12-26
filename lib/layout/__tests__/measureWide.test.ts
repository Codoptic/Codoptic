import { describe, expect, it } from 'vitest';
import { nodeLabelLayout } from '../measure';

describe('wide characters', () => {
  it('measures CJK text about one em per character, so a label does not overflow its box', () => {
    // 6 CJK characters at font size 11 should be about 66px, not the ~36px the Latin average gave.
    const cjk = nodeLabelLayout('支付订单系统').textWidth;
    expect(cjk).toBeGreaterThanOrEqual(6 * 11 * 0.95);
  });

  it('keeps Latin text at its old width', () => {
    const latin = nodeLabelLayout('abcdefghi').textWidth;
    expect(latin).toBeLessThan(9 * 11 * 0.6);
  });
});
