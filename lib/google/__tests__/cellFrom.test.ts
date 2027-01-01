import { describe, expect, it } from 'vitest';
import { cellFrom } from '../engineFiles';

describe('what a typed cell becomes in a new sheet', () => {
  it('an amount is a number, so sums work', () => {
    expect(['1200', '-4', '0', '0.5', '12.75'].map(cellFrom)).toEqual([1200, -4, 0, 0.5, 12.75]);
  });
  it('a phone number, a post code and a long account number keep every digit', () => {
    for (const text of ['0412345678', '0200', '4111111111111111', '00']) expect(cellFrom(text)).toBe(text);
  });
});
