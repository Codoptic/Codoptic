import { describe, expect, it } from 'vitest';
import { ICONS } from '../parts';
import { ICON_WORD_NAMES, iconFor } from '../icon-words';

describe('icons follow the words of their row', () => {
  it('a row about speed gets the bolt, not a truck', () => {
    expect(iconFor('Speed')).toBe('bolt');
  });

  it('a pause row gets no cup', () => {
    expect(iconFor('Pause')).toBeUndefined();
  });

  it('a row with no word that names an icon gets none', () => {
    expect(iconFor('Pay')).toBeUndefined();
    expect(iconFor('Terms of use')).toBeUndefined();
  });

  it('a row about a ride or a bike gets the place pin', () => {
    expect(iconFor('Unlock a bike')).toBe('pin');
  });

  it('every icon the words can name exists in the icon set', () => {
    for (const name of ICON_WORD_NAMES) expect(ICONS[name], name).toBeDefined();
  });
});
