import { describe, expect, it } from 'vitest';
import { createRateLimiter, settleHeight, themeOfDocument } from '../messages';
import { CARD_MAX_HEIGHT_PX, CARD_MIN_HEIGHT_PX, CARD_SIZE_REPORTS_PER_SECOND, CARD_START_HEIGHT_PX } from '../constants';

const limits = { min: CARD_MIN_HEIGHT_PX, max: CARD_MAX_HEIGHT_PX, hovering: false };

describe('a card takes the height its view reports (messages.ts, constants.ts)', () => {
  it('the floor: a short report is taken up to the floor, not below it', () => {
    expect(settleHeight(CARD_START_HEIGHT_PX, 10, limits)).toEqual({ apply: CARD_MIN_HEIGHT_PX, hold: null });
    expect(CARD_MIN_HEIGHT_PX).toBe(80);
  });

  it('the cap: a tall report is taken up to the fixed limit', () => {
    expect(settleHeight(CARD_START_HEIGHT_PX, 5000, limits)).toEqual({ apply: CARD_MAX_HEIGHT_PX, hold: null });
  });

  it('a card that never reports keeps a medium height, between the floor and the cap', () => {
    expect(CARD_START_HEIGHT_PX).toBeGreaterThan(CARD_MIN_HEIGHT_PX);
    expect(CARD_START_HEIGHT_PX).toBeLessThan(CARD_MAX_HEIGHT_PX);
  });

  it('a shrink is held while the pointer is over the card, and a grow applies at once', () => {
    const over = { ...limits, hovering: true };
    expect(settleHeight(300, 150, over)).toEqual({ apply: null, hold: 150 });
    expect(settleHeight(300, 380, over)).toEqual({ apply: 380, hold: null });
  });

  it('a flood of reports is cut to a few a second: the rest are ignored', () => {
    const gate = createRateLimiter(CARD_SIZE_REPORTS_PER_SECOND);
    let taken = 0;
    for (let i = 0; i < 200; i += 1) if (gate.take(1000 + i)) taken += 1;
    expect(taken).toBe(CARD_SIZE_REPORTS_PER_SECOND);
    expect(gate.take(3000)).toBe(true);
  });

  it('a non-number report is the floor, never a crash', () => {
    expect(settleHeight(200, Number.NaN, limits).apply).toBe(CARD_MIN_HEIGHT_PX);
  });
});

describe('the theme a card is told is Codoptic\'s own (messages.ts)', () => {
  it('uses the document\'s setting when there is one, and the system\'s only when there is none', () => {
    expect(themeOfDocument('light', true)).toBe('light');
    expect(themeOfDocument('dark', false)).toBe('dark');
    expect(themeOfDocument(undefined, true)).toBe('dark');
    expect(themeOfDocument('system', false)).toBe('light');
  });
});
