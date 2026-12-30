import { describe, expect, it } from 'vitest';
import { effectiveMove, motionNote } from './motion';

describe('motion', () => {
  it('keeps the camera move when the system does not ask for less motion', () => {
    expect(effectiveMove('push_in', false)).toBe('push_in');
    expect(motionNote(false, 'push_in')).toBeNull();
  });

  it('shows a cut without the camera move when the system asks for less motion, and says so', () => {
    expect(effectiveMove('push_in', true)).toBe('hold');
    expect(motionNote(true, 'push_in')).toBe('Camera moves are off because your system asks for less motion.');
    expect(motionNote(true, 'hold')).toBeNull();
  });
});
