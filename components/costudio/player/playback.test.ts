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

describe('camera and captions', () => {
  it('moves the picture as the export does over the shot, and holds it still when the move is off', async () => {
    const { cameraTransform } = await import('./cameraTransform');
    expect(cameraTransform('hold', 0.5, false)).toBe('none');
    expect(cameraTransform('push_in', 0, false)).toBe('scale(1)');
    expect(cameraTransform('push_in', 1, false)).toBe('scale(1.2)');
    expect(cameraTransform('pull_out', 1, false)).toBe('scale(1)');
    expect(cameraTransform('pull_out', 0, false)).toBe('scale(1.2)');
    // A pan keeps the window at the focus on the other axis: the middle (0.5) moves it by 10%, a person (0.33) by 6.6%.
    expect(cameraTransform('pan_right', 1, false)).toBe('translate3d(-20%, -10%, 0) scale(1.2)');
    expect(cameraTransform('pan_left', 0, false)).toBe('translate3d(-20%, -10%, 0) scale(1.2)');
    expect(cameraTransform('pan_left', 1, false)).toBe('translate3d(0%, -10%, 0) scale(1.2)');
    expect(cameraTransform('tilt_up', 1, false, { x: 0.5, y: 0.33 })).toBe('translate3d(-10%, 0%, 0) scale(1.2)');
    expect(cameraTransform('tilt_up', 0, false, { x: 0.5, y: 0.33 })).toBe('translate3d(-10%, -20%, 0) scale(1.2)');
    expect(cameraTransform('tilt_down', 1, false, { x: 0.5, y: 0.33 })).toBe('translate3d(-10%, -20%, 0) scale(1.2)');
    expect(cameraTransform('push_in', 1, true)).toBe('none');
  });

  it('finds the word being said at a time, and none before or after the line', async () => {
    const { wordIndexAt } = await import('./playback');
    const words = [{ text: 'one', start: 0, end: 1 }, { text: 'two', start: 1, end: 2 }];
    expect(wordIndexAt(words, 0.5)).toBe(0);
    expect(wordIndexAt(words, 1.5)).toBe(1);
    expect(wordIndexAt(words, 2.5)).toBe(-1);
    expect(wordIndexAt([], 0)).toBe(-1);
  });
});
