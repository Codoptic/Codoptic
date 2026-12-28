import { describe, expect, it } from 'vitest';
import { addressOf, placeFrom } from '../place';

describe('where the phone page is', () => {
  it('reads the address the way it was written', () => {
    expect(placeFrom('')).toEqual({ tab: 'tic', run: null });
    expect(placeFrom('?tab=more')).toEqual({ tab: 'more', run: null });
    expect(placeFrom('?tab=nope')).toEqual({ tab: 'tic', run: null });
    expect(placeFrom('?tab=tic')).toEqual({ tab: 'tic', run: null });
    expect(placeFrom('?run=run%3A1')).toEqual({ tab: 'sessions', run: 'run:1' });
  });

  it('opens the new session form for ?new=1, and fills nothing itself', () => {
    expect(placeFrom('?new=1&project=fretboard&q=fix%20the%20login')).toEqual({ tab: 'new', run: null });
    expect(placeFrom('?new=1&run=run%3A1')).toEqual({ tab: 'sessions', run: 'run:1' });
  });

  it('writes the address back the same way', () => {
    expect(addressOf({ tab: 'sessions', run: 'run:1' })).toBe('/phone?run=run%3A1');
    expect(addressOf({ tab: 'new', run: null })).toBe('/phone?tab=new');
    expect(addressOf({ tab: 'sessions', run: null })).toBe('/phone?tab=sessions');
    expect(addressOf({ tab: 'tic', run: null })).toBe('/phone');
  });
});
