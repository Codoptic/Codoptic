import { describe, expect, it } from 'vitest';
import { canTakeBack } from './undoState';

describe('canTakeBack', () => {
  it('has nothing to take back on a new design', () => {
    expect(canTakeBack([])).toBe(false);
  });

  it('can take back after a change, and not after taking it back', () => {
    expect(canTakeBack([{}])).toBe(true);
    expect(canTakeBack([{}, { undoes: 1 }])).toBe(false);
  });

  it('counts a put-back as a step again, so the change can be taken back once more', () => {
    expect(canTakeBack([{}, {}, { undoes: 2 }])).toBe(true);
  });
});
