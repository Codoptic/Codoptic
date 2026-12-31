import { describe, expect, it } from 'vitest';
import { canPutBack, canTakeBack } from './undoState';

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

describe('canPutBack', () => {
  it('has nothing to put back on a new design or after a change', () => {
    expect(canPutBack([])).toBe(false);
    expect(canPutBack([{}])).toBe(false);
  });

  it('can put back right after a take-back, and not after a new change', () => {
    expect(canPutBack([{}, { undoes: 1 }])).toBe(true);
    expect(canPutBack([{}, { undoes: 1 }, {}])).toBe(false);
  });

  it('has nothing more to put back once the change is put back', () => {
    expect(canPutBack([{}, { undoes: 1 }, { redoes: 1 }])).toBe(false);
  });
});
