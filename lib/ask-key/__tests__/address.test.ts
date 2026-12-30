import { describe, expect, it } from 'vitest';
import { askBoxAddress, isCodopticAddress } from '../address';

describe('the addresses the ask box may show', () => {
  it('shows only Codoptic on 127.0.0.1 at its own port', () => {
    expect(askBoxAddress(3230)).toBe('http://127.0.0.1:3230/ask');
    expect(isCodopticAddress('http://127.0.0.1:3230/ask', 3230)).toBe(true);
    expect(isCodopticAddress('http://127.0.0.1:3230/tic?conversation=x', 3230)).toBe(true);
  });

  it('refuses another host, another port, another scheme and a user name in the address', () => {
    expect(isCodopticAddress('http://localhost:3230/ask', 3230)).toBe(false);
    expect(isCodopticAddress('http://127.0.0.1:3231/ask', 3230)).toBe(false);
    expect(isCodopticAddress('https://127.0.0.1:3230/ask', 3230)).toBe(false);
    expect(isCodopticAddress('http://127.0.0.1.evil.example:3230/ask', 3230)).toBe(false);
    expect(isCodopticAddress('http://user@127.0.0.1:3230/ask', 3230)).toBe(false);
    expect(isCodopticAddress('https://example.com/', 3230)).toBe(false);
    expect(isCodopticAddress('not a url', 3230)).toBe(false);
    expect(isCodopticAddress('file:///etc/passwd', 3230)).toBe(false);
  });
});
