import { describe, expect, it } from 'vitest';
import { plainWords, textEditKey } from './textKeys';

describe('textEditKey', () => {
  it('saves on Enter and on Escape, so Escape keeps the change', () => {
    expect(textEditKey('Enter', false)).toBe('save');
    expect(textEditKey('Escape', false)).toBe('save');
  });

  it('starts a new line on Shift+Enter and leaves other keys to the field', () => {
    expect(textEditKey('Enter', true)).toBe('newline');
    expect(textEditKey('a', false)).toBe('none');
  });
});

describe('plainWords', () => {
  it('keeps the words of a paste and drops the styling and the hidden characters', () => {
    expect(plainWords('Hello\r\n\u200bWorld\tbig\u00a0day\ufeff')).toBe('Hello\nWorld big day');
  });
});
