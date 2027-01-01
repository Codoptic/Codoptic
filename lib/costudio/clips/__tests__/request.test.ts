// @vitest-environment node
/** The words, frames and size a clip is made from, worked out from the shot. Pure: no file, no network. */
import { describe, expect, it } from 'vitest';
import { project, shot } from '../../__tests__/fixtures';
import { clipRequestFor, clipWordsFor, framesFor, sizeFor } from '../request';

describe('the words for a clip', () => {
  it('puts the film style first, then what happens, what stays still, then the camera', () => {
    const p = project();
    const s = shot('s1', { action: 'The baker lifts the tray out of the oven.', move: 'push_in' });
    const words = clipWordsFor(p, s);
    expect(words.indexOf('warm film grain')).toBeLessThan(words.indexOf('The baker lifts the tray'));
    expect(words.indexOf('The baker lifts the tray')).toBeLessThan(words.indexOf('The rest of the picture stays still.'));
    expect(words.endsWith('The camera stays steady.')).toBe(true);
    // The move is the film's to add, so the words never name it.
    expect(words).not.toContain('pushes in');
  });

  it('keeps the camera fixed when the shot holds still, and falls back to the picture when there is no action', () => {
    const p = project();
    expect(clipWordsFor(p, shot('s1', { action: 'Rain falls.', move: 'hold' }))).toContain('The camera stays steady.');
    expect(clipWordsFor(p, shot('s1', { action: '', picture: 'A red door on a brick wall.', move: 'hold' }))).toContain('A red door on a brick wall.');
    // With nothing said about movement, the clip still moves.
    expect(clipWordsFor(p, shot('s1', { action: '', picture: 'A red door on a brick wall.', move: 'hold' }))).toContain('moves gently and naturally');
    expect(clipWordsFor(p, shot('s1', { action: '', move: 'hold' }))).not.toContain('stays still');
  });

  it('names a reference only when the shot names it, in one plain clause', () => {
    const p = project();
    const words = clipWordsFor(p, shot('s1', { action: 'The owner waves.', move: 'hold' }));
    expect(words).toContain('The owner is woman, 50s, apron');
    expect(clipWordsFor(p, shot('s2', { action: 'Rain falls.', move: 'hold' }))).not.toContain('apron');
  });
});

describe('the frames and the size', () => {
  it('asks for the shot plus the 4 dropped frames, as 4n+1, at most 121', () => {
    expect(framesFor(4)).toBe(101);
    expect(framesFor(1)).toBe(29);
    expect(framesFor(20)).toBe(121);
  });

  it('uses the sizes Codoptic makes: a landscape, a portrait and a square', () => {
    expect(sizeFor('16:9')).toEqual({ width: 832, height: 480 });
    expect(sizeFor('9:16')).toEqual({ width: 480, height: 832 });
    expect(sizeFor('1:1')).toEqual({ width: 640, height: 640 });
    expect(sizeFor('4:5')).toEqual({ width: 480, height: 832 });
  });

  it('gives the request for a shot: words, size, frames and the length it will be', () => {
    const req = clipRequestFor(project(), shot('s1', { action: 'Rain falls.', seconds: 4 }), '16:9');
    expect(req).toMatchObject({ ok: true, width: 832, height: 480, frames: 101, seconds: 97 / 24 });
  });
});

describe('the words go through the picture rules', () => {
  it('refuses words that ask for a sexual picture, and says so plainly', () => {
    const req = clipRequestFor(project(), shot('s1', { action: 'A nude woman turns around.' }), '16:9');
    expect(req.ok).toBe(false);
    if (!req.ok) expect(req.says.length).toBeGreaterThan(10);
  });
});
