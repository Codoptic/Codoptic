import { describe, expect, it } from 'vitest';
import type { Shot } from '@/lib/costudio/types';
import { BREATH_SECONDS, lengthNote, placeShots, spokenSeconds } from './timing';

const shot = (id: string, extra: Partial<Shot> = {}): Shot => ({
  id, name: id, scene: '', picture: '', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});

describe('timing', () => {
  it('counts the spoken line at the voice rate', () => {
    const thirty = Array.from({ length: 30 }, () => 'word').join(' ');
    expect(spokenSeconds(thirty, 150)).toBeCloseTo(12, 5);
    expect(spokenSeconds('', 150)).toBe(0);
  });

  it('keeps the asked length when the line fits, and lengthens the shot when it does not', () => {
    const short = placeShots([shot('a', { line: 'Hello there' })], 160);
    expect(short[0]!.seconds).toBe(5);
    const long = Array.from({ length: 30 }, () => 'word').join(' ');
    const placed = placeShots([shot('b', { line: long, seconds: 5 })], 150);
    expect(placed[0]!.seconds).toBeCloseTo(12 + BREATH_SECONDS, 5);
  });

  it('places shots one after another and overlaps only a crossfade', () => {
    const placed = placeShots([shot('a'), shot('b', { cut: 'crossfade' }), shot('c', { cut: 'fade_black' })], 160);
    expect(placed.map((p) => p.start)).toEqual([0, 5, 10]);
    expect(placed.map((p) => p.overlap)).toEqual([0, 0.5, 0]);
  });

  it('spreads the words of a line evenly over its time', () => {
    const [p] = placeShots([shot('a', { line: 'one two' })], 60);
    expect(p!.words.map((w) => w.text)).toEqual(['one', 'two']);
    expect(p!.words[0]!.start).toBe(0);
    expect(p!.words[1]!.end).toBeCloseTo(2, 5);
  });

  it('says plainly when a spoken line is longer than its shot, in the words the screen shows', () => {
    const line = Array.from({ length: 19 }, () => 'word').join(' ');
    expect(lengthNote(shot('a', { line }), 186)).toBe('6.1 of 5 s: the shot will be longer');
    expect(lengthNote(shot('b', { line: 'short' }), 160)).toBeNull();
  });
});
