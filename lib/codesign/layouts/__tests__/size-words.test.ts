import { describe, expect, it } from 'vitest';
import { sizeFromWords } from '../size-words';

describe('sizeFromWords: the size a person names decides the board size', () => {
  it.each([
    ['LinkedIn banner', 'wide'],
    ['Twitter header image', 'wide'],
    ['Instagram square', 'square'],
    ['a 1:1 post', 'square'],
    ['Instagram story', 'story'],
    ['vertical reel cover', 'story'],
    ['16:9 slide', 'slide'],
    ['pitch deck slide', 'slide'],
    ['A4 flyer', 'page'],
    ['A4 landscape handout', 'page-landscape'],
    ['one page summary deck', 'slide'],
    ['A3 poster', 'poster'],
    ['phone app screen', 'phone'],
    ['web page hero', 'web'],
    ['landing page', 'web'],
  ])('reads "%s" as %s', (words, size) => {
    expect(sizeFromWords(words)).toBe(size);
  });

  it('does not read a bare "one page" as a page size', () => {
    expect(sizeFromWords('one page summary')).toBeUndefined();
  });

  it('returns nothing when no size is named', () => {
    expect(sizeFromWords('Tea room opening notice')).toBeUndefined();
  });
});
