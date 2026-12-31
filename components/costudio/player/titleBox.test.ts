import { describe, expect, it } from 'vitest';
import { placeTitle } from './titleBox';

describe('where a title sits in the player', () => {
  it('puts an upper title where the film puts it, centred on its height', () => {
    const p = placeTitle('upper', '16:9');
    expect(p.top).toBe('24.00%');
    expect(p.transform).toBe('translateY(-50%)');
    expect(p.left).toBe('6.00%');
  });

  it('keeps a phone title clear of the right edge, as the film does', () => {
    expect(placeTitle('centre', '9:16').right).toBe('12.00%');
  });
});
