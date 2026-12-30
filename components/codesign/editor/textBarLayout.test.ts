import { describe, expect, it } from 'vitest';
import { textBarSpot } from './textBarLayout';

const room = { w: 1000, h: 700 };
const bar = { w: 560, h: 36 };

describe('textBarSpot', () => {
  it('goes above the words when there is room and nothing is there', () => {
    const at = textBarSpot({ x: 300, y: 200, w: 200, h: 40 }, bar, room, []);
    expect(at.top).toBe(200 - 36 - 8);
    expect(at.left).toBe(300);
  });

  it('never covers the selected words', () => {
    const anchor = { x: 300, y: 200, w: 200, h: 40 };
    const at = textBarSpot(anchor, bar, room, []);
    const overlaps = at.top < anchor.y + anchor.h && anchor.y < at.top + bar.h && at.left < anchor.x + anchor.w && anchor.x < at.left + bar.w;
    expect(overlaps).toBe(false);
  });

  it('moves to the other side rather than covering the next board', () => {
    const anchor = { x: 100, y: 200, w: 200, h: 40 };
    const nextBoard = { x: 0, y: 100, w: 400, h: 90 };
    const at = textBarSpot(anchor, bar, room, [nextBoard]);
    const hits = at.top < nextBoard.y + nextBoard.h && nextBoard.y < at.top + bar.h && at.left < nextBoard.x + nextBoard.w && nextBoard.x < at.left + bar.w;
    expect(hits).toBe(false);
  });

  it('keeps the bar inside the canvas', () => {
    const at = textBarSpot({ x: 900, y: 2, w: 80, h: 20 }, bar, room, []);
    expect(at.left + bar.w).toBeLessThanOrEqual(room.w);
    expect(at.top).toBeGreaterThanOrEqual(0);
  });
});
