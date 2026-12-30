import { describe, expect, it } from 'vitest';
import { designHref, designIdFromPictureName } from './designLinks';

describe('design links from pictures', () => {
  it('finds the design from the name Tic gives its picture', () => {
    expect(designIdFromPictureName('design-0123456789abcdef-s1.png')).toBe('0123456789abcdef');
    expect(designIdFromPictureName('design-0123456789abcdef-board_2.png')).toBe('0123456789abcdef');
  });

  it('ignores other files, and names that are not a design id', () => {
    expect(designIdFromPictureName('photo.png')).toBeNull();
    expect(designIdFromPictureName('design-../../etc-s1.png')).toBeNull();
    expect(designIdFromPictureName('design-0123456789ABCDEF-s1.png')).toBeNull();
    expect(designHref('0123456789abcdef')).toBe('/codesign/0123456789abcdef');
    expect(designHref('../x')).toBeNull();
  });
});
