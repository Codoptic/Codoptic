import { describe, expect, it } from 'vitest';
import { CONVERSATION_MIN_WIDTH, SESSIONS_WIDTH, WORK_WIDTH, fitPanelWidths } from '../workspace/panelWidths';

describe('side panel widths on a small window', () => {
  it('leaves them alone when they fit', () => {
    expect(fitPanelWidths(1600, 420, 480, true, true)).toEqual({ left: 420, right: 480 });
  });

  it('keeps the conversation its room by shrinking both', () => {
    const { left, right } = fitPanelWidths(1211, 420, 480, true, true);
    expect(1211 - 76 - left - right).toBeGreaterThanOrEqual(CONVERSATION_MIN_WIDTH - 1);
    expect(left).toBeGreaterThanOrEqual(SESSIONS_WIDTH.min);
    expect(right).toBeGreaterThanOrEqual(WORK_WIDTH.min);
  });

  it('never goes below a usable panel, and ignores a hidden one', () => {
    expect(fitPanelWidths(800, 420, 600, true, true)).toEqual({ left: SESSIONS_WIDTH.min, right: WORK_WIDTH.min });
    expect(fitPanelWidths(1100, 420, 700, false, true)).toEqual({ left: 420, right: 604 });
  });
});
