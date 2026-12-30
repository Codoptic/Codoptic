import { describe, expect, it } from 'vitest';
import type { Placed } from '@/lib/costudio/types';
import { filmSeconds, frameAt } from './playback';

const placed = (shot: string, start: number, seconds: number): Placed => ({ shot, start, seconds, overlap: 0, words: [] });

describe('playback clock', () => {
  const film = [placed('a', 0, 5), placed('b', 5, 4), placed('c', 9, 3)];

  it('finds the shot at a time and how far into it we are', () => {
    expect(frameAt(film, 0)).toEqual({ index: 0, local: 0 });
    expect(frameAt(film, 5.5)).toEqual({ index: 1, local: 0.5 });
    expect(frameAt(film, 11)).toEqual({ index: 2, local: 2 });
  });

  it('stops at the end of the last shot, and the film is as long as its shots', () => {
    expect(filmSeconds(film)).toBe(12);
    expect(frameAt(film, 99)).toEqual({ index: 2, local: 3 });
    expect(frameAt([], 3)).toEqual({ index: -1, local: 0 });
  });
});
