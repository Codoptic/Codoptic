import { describe, expect, it } from 'vitest';
import type { Shot } from '@/lib/costudio/types';
import { stepStart, stepTrim, trimFloor, needWords, trimMove } from './trim';

const shot = (extra: Partial<Shot> = {}): Shot => ({ id: 's1', name: 's1', scene: 'main', picture: 'p', action: '', references: [], line: 'Come in', title: null, seconds: 4, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra });

describe('trim the end of a shot', () => {
  it('a shot with no line can go down to the shot minimum', () => {
    expect(trimFloor(shot({ line: '' }), null)).toBe(1);
  });
  it('a shot with a line stops at the time the line needs, and says so', () => {
    const floor = trimFloor(shot(), 3.2);
    expect(floor).toBe(3.2);
    expect(stepTrim(3.3, -0.1, floor, true)).toEqual({ seconds: 3.2, note: null });
    expect(stepTrim(3.2, -0.1, floor, true)).toEqual({ seconds: 3.2, note: 'The voice needs 3.2 s' });
  });
  it('says "about" when the length is only an estimate', () => {
    expect(stepTrim(3.2, -0.1, 3.2, false).note).toBe('The voice will need about 3 s');
    expect(needWords(3.2, false)).toBe('The voice will need about 3 s');
    expect(needWords(3.2, true)).toBe('The voice needs 3.2 s');
  });
  it('moves by a tenth of a second and never past the shot maximum', () => {
    expect(stepTrim(4, 0.1, 1)).toEqual({ seconds: 4.1, note: null });
    expect(stepTrim(20, 0.1, 1)).toEqual({ seconds: 20, note: null });
  });
  it('a line a split carried is not a floor: the shot goes to its minimum', () => {
    expect(trimFloor(shot({ carry: 'n1' }), 8)).toBe(1);
  });
});

describe('trim the start of a shot', () => {
  it('a clip starts later by moving its in-point into the clip and keeps its end', () => {
    expect(stepStart({ seconds: 4, from: 0, still: false }, 0.5, 1)).toEqual({ from: 0.5, seconds: 3.5, note: null });
  });
  it('a clip starts earlier only when it has room before its in-point', () => {
    expect(stepStart({ seconds: 3.5, from: 0.5, still: false }, -0.5, 1)).toEqual({ from: 0, seconds: 4, note: null });
    expect(stepStart({ seconds: 3.5, from: 0, still: false }, -0.5, 1)).toEqual({ from: 0, seconds: 3.5, note: null });
  });
  it('stops where the line needs the time, and says why', () => {
    expect(stepStart({ seconds: 3.2, from: 1, still: false }, 0.5, 3.2, true)).toEqual({ from: 1, seconds: 3.2, note: 'The voice needs 3.2 s' });
  });
  it('a still changes its length from the start, as its end does', () => {
    expect(stepStart({ seconds: 4, from: 0, still: true }, -0.5, 1, false)).toEqual({ from: 0, seconds: 4.5, note: null });
  });
});

describe('one trim step, as the screen makes it', () => {
  it('an end on a clip stops at the clip length, and a start keeps the end', () => {
    const clip = shot({ seconds: 2, clip: 't1', takes: [{ id: 't1', kind: 'clip', asset: 'a', mime: 'video/mp4', width: 1, height: 1, seconds: 4.9, trimFrom: 1, by: 'x', prompt: '', costCents: 0, at: 0 }] });
    expect(trimMove(clip, 'end', 5, null)).toEqual({ from: 1, seconds: 3.9, note: null });
    expect(trimMove(clip, 'start', -5, null)).toEqual({ from: 0, seconds: 3, note: null });
  });
});
