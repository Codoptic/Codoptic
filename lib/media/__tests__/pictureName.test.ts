// @vitest-environment node
/** A picture's saved name comes from what was asked, short and safe to save on any system. */
import { describe, expect, it } from 'vitest';
import { pictureNameFor } from '../pictureName';

describe('pictureNameFor', () => {
  it('uses the first few words of what was asked, lower case, with the extension', () => {
    expect(pictureNameFor('A fox in the snow, for the README header!', 'png', () => false)).toBe('a-fox-in-the-snow-for.png');
  });

  it('adds a number when the name is taken, and keeps the first name', () => {
    const taken = new Set(['fox.png']);
    expect(pictureNameFor('Fox', 'png', (name) => taken.has(name))).toBe('fox-2.png');
    expect(pictureNameFor('Fox', 'png', (name) => name === 'fox.png' || name === 'fox-2.png')).toBe('fox-3.png');
  });

  it('falls back to a plain name when nothing usable was asked, and never leaves a path or a dot', () => {
    expect(pictureNameFor('../../ ... ///', 'jpg', () => false)).toBe('picture.jpg');
    expect(pictureNameFor('x'.repeat(300), 'webp', () => false)).toMatch(/^[a-z0-9-]{1,48}\.webp$/);
  });
});
