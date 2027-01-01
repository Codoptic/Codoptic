import { describe, expect, it } from 'vitest';
import { maskRefusalFor } from '../service';

describe('a mask', () => {
  it('is refused in words, because no route reads it', () => {
    const words = maskRefusalFor({ mask: new Uint8Array([1, 2, 3]) });
    expect(words).toMatch(/not available yet/);
  });

  it('is not refused when there is no mask', () => {
    expect(maskRefusalFor({})).toBeNull();
  });
});
