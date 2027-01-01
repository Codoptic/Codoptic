import { describe, expect, it } from 'vitest';
import { filmMoveFor, tailWordsOf } from '../clipCamera';

/**
 * One rule for the move a shot's picture gets: the film, the preview and the editor's words all call filmMoveFor. An older clip
 * (no steady camera in its words) holds; a steady clip and a still get the shot's move. These fail on eaa408ff, where the editor's
 * words used the shot's move for every clip.
 */
describe('the move a picture really gets', () => {
  it('holds an older clip whatever the shot move is, so its words do not ask for the move twice', () => {
    expect(filmMoveFor('push_in', { steady: false })).toBe('hold');
  });

  it('gives a steady clip and a still the shot move', () => {
    expect(filmMoveFor('push_in', { steady: true })).toBe('push_in');
    expect(filmMoveFor('push_in', null)).toBe('push_in');
  });

  it('tells the editor the move the film uses for an older shorter clip', () => {
    const words = tailWordsOf(filmMoveFor('push_in', { steady: false }), 3, 8);
    expect(words).toContain('slowly push in on its last frame');
    expect(words).not.toContain('camera moves');
  });
});
