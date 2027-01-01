import { describe, expect, it } from 'vitest';
import type { Shot } from '@/lib/costudio/types';
import { stepTrim, trimFloor } from './trim';

const shot = (extra: Partial<Shot> = {}): Shot => ({ id: 's1', name: 's1', scene: 'main', picture: 'p', action: '', references: [], line: 'Come in', title: null, seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra });

describe('trim the end of a shot', () => {
  it('a shot with no line can go down to the shot minimum', () => {
    expect(trimFloor(shot({ line: '' }), null)).toBe(1);
  });
  it('a shot with a line stops at the time the line needs, and says so', () => {
    const floor = trimFloor(shot(), 3.2);
    expect(floor).toBe(3.2);
    expect(stepTrim(3.3, -0.1, floor)).toEqual({ seconds: 3.2, note: null });
    expect(stepTrim(3.2, -0.1, floor)).toEqual({ seconds: 3.2, note: 'The voice needs 3.2 s' });
  });
  it('moves by a tenth of a second and never past the shot maximum', () => {
    expect(stepTrim(4, 0.1, 1)).toEqual({ seconds: 4.1, note: null });
    expect(stepTrim(20, 0.1, 1)).toEqual({ seconds: 20, note: null });
  });
  it('a line a split carried is not a floor: the shot goes to its minimum', () => {
    expect(trimFloor(shot({ carry: 'n1' }), 8)).toBe(1);
  });
});
