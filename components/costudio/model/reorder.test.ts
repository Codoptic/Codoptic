import { describe, expect, it } from 'vitest';
import { keyboardMove, moveIndex } from './reorder';

describe('reorder', () => {
  it('moves an item to a place in the list and keeps the place inside it', () => {
    expect(moveIndex(0, 2, 4)).toBe(2);
    expect(moveIndex(3, 0, 4)).toBe(0);
    expect(moveIndex(1, 99, 4)).toBe(3);
    expect(moveIndex(1, -4, 4)).toBe(0);
  });

  it('gives the place for an Alt+Arrow step, or null at either end', () => {
    expect(keyboardMove(1, 'ArrowRight', 3)).toBe(2);
    expect(keyboardMove(1, 'ArrowLeft', 3)).toBe(0);
    expect(keyboardMove(2, 'ArrowRight', 3)).toBeNull();
    expect(keyboardMove(0, 'ArrowLeft', 3)).toBeNull();
    expect(keyboardMove(0, 'ArrowDown', 3)).toBeNull();
  });
});
