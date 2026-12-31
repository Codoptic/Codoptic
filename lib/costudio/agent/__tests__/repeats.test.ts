import { describe, expect, it } from 'vitest';
import { meaningWords, repeatsIn, sameMeaning } from '../repeats';
import { RECORDED } from './recorded';

describe('meaningWords and sameMeaning: a line that says the same thing is a repeat, even in other words', () => {
  it('keeps the meaning and drops filler and place names, with synonyms matched', () => {
    const m = meaningWords('Freshly baked bread waiting for you every morning on Hill Street.');
    expect(m).toEqual(expect.arrayContaining(['fresh', 'bake', 'bread', 'daily']));
    expect(m).not.toContain('hill');
    expect(m).not.toContain('for');
  });

  it('says a repeat when the meaning is shared, and not when the lines only share a place', () => {
    expect(sameMeaning('Freshly baked bread waiting for you every morning on Hill Street.', 'Fresh sourdough and rye baked every single morning.')).toBe(true);
    expect(sameMeaning('Freshly baked bread waiting for you every morning on Hill Street.', 'Visit us on Hill Street, open 6am to 2pm.')).toBe(false);
    expect(sameMeaning('A close-up of scored raw dough ready for the oven.', 'Golden loaves on a wooden counter in morning light.')).toBe(false);
  });
});

describe('repeatsIn on the recorded bakery advert (plan-1)', () => {
  it('finds the lines that say "baked fresh every morning" again, and leaves the call to act alone', () => {
    const shots = RECORDED.find((r) => r.name === 'plan-1')!.shots;
    const found = repeatsIn(shots.map((s) => ({ text: s.line, kind: 'line' as const })));
    expect(found).toEqual([
      { shot: 2, of: 1 },
      { shot: 3, of: 1 },
      { shot: 4, of: 1 },
      { shot: 5, of: 1 },
    ]);
  });

  it('finds no repeat in a film whose shots each say something new', () => {
    expect(repeatsIn([{ text: 'The boat leaves at dawn.', kind: 'line' }, { text: 'Gulls follow the nets.', kind: 'line' }, { text: 'Come home before dark.', kind: 'line' }])).toEqual([]);
  });
});

describe('repeatsIn for pictures: they share light and place, so they need more in common than lines', () => {
  it('does not call two pictures a repeat for sharing only the morning light', () => {
    expect(repeatsIn([
      { text: 'Golden crusty loaves of freshly baked bread resting on a rustic wooden counter bathed in morning light', kind: 'picture' },
      { text: 'A welcoming bakery storefront on Hill Street in the morning light', kind: 'picture' },
    ])).toEqual([]);
  });
});
