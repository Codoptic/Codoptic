import { describe, expect, it } from 'vitest';
import { EDITOR_MIN_WIDTH, fitPanelWidths } from '../workspace/panelWidths';

describe('side panel widths on a small window', () => {
  it('leaves them alone when they fit', () => {
    expect(fitPanelWidths(1600, 420, 380, true, true)).toEqual({ left: 420, right: 380 });
  });

  it('keeps the editor its room by shrinking both', () => {
    const { left, right } = fitPanelWidths(1211, 420, 380, true, true);
    expect(1211 - 84 - left - right).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH - 1);
    expect(left).toBeGreaterThanOrEqual(260);
    expect(right).toBeGreaterThanOrEqual(300);
  });

  it('never goes below a usable panel, and ignores a hidden one', () => {
    expect(fitPanelWidths(800, 500, 600, true, true)).toEqual({ left: 260, right: 300 });
    expect(fitPanelWidths(1100, 500, 600, false, true)).toEqual({ left: 500, right: 596 });
  });
});
