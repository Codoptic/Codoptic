/**
 * V11 point 5: a visitor's name and comment lose the characters that hide text, but keep the joiners that emoji, Persian and
 * Hindi need to read correctly.
 */
import { describe, expect, it } from 'vitest';
import { plainText } from '../comments';

describe('plainText', () => {
  it('removes zero-width spaces, word joiners, the byte-order mark and tag characters', () => {
    expect(plainText('Ig\u200Bnore\u2060 this\uFEFF')).toBe('Ignore this');
    expect(plainText('a\u{E0041}\u{E0042}b')).toBe('ab');
  });

  it('removes a joiner that joins nothing', () => {
    expect(plainText('\u200Dhello')).toBe('hello');
    expect(plainText('word \u200C end')).toBe('word  end');
  });

  it('keeps the joiners of a family emoji, so it still shows as one', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(plainText(family)).toBe(family);
    expect(plainText(`love ${family}`)).toBe(`love ${family}`);
  });

  it('keeps a Persian word with its non-joiner, and a Hindi word with its joiner', () => {
    const persian = 'می\u200Cخواهم';
    expect(plainText(persian)).toBe(persian);
    const hindi = 'क\u094D\u200Dष';
    expect(plainText(hindi)).toBe(hindi);
  });

  it('keeps the line breaks of a comment', () => {
    expect(plainText('one\r\ntwo')).toBe('one\ntwo');
  });
});
