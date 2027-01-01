import { beforeEach, describe, expect, it } from 'vitest';
import { claimLive, liveOrParked, resetLiveForTests } from '../liveCards';

// A card that is evicted while its view is still being read must not turn live again when the read finishes.
describe('a view that finishes loading after it was moved out of the way (liveCards.ts)', () => {
  beforeEach(() => resetLiveForTests());

  it('stays parked when its read finishes after three newer cards took the live places', () => {
    claimLive('a');
    claimLive('b');
    claimLive('c');
    claimLive('d');
    expect(liveOrParked('a')).toBe('parked');
    expect(liveOrParked('d')).toBe('live');
  });

  it('a card that still holds its place goes live', () => {
    claimLive('a');
    expect(liveOrParked('a')).toBe('live');
  });
});
