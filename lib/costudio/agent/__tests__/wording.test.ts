import { describe, expect, it } from 'vitest';
import { localiseSpelling, plainName, spellingFor } from '../wording';

describe('plainName: a shot name is plain words for the person, never a role or a number', () => {
  it('keeps a plain name the model wrote', () => {
    expect(plainName('Bread on the counter', 'anything', 1)).toBe('Bread on the counter');
  });

  it('replaces a role or a number with words taken from the picture', () => {
    expect(plainName('hook', 'Golden crusty loaves of freshly baked bread resting on a rustic wooden counter', 1)).toBe('Golden crusty loaves');
    expect(plainName('detail_1', 'A close-up of a warm brass lantern mechanism glowing brightly', 2)).toBe('Warm brass lantern mechanism');
    expect(plainName('Shot 3', 'A wooden fishing boat drifting alone on a dark sea', 3)).toBe('Wooden fishing boat');
  });

  it('falls back to a plain word and the shot number only when there is no picture to read', () => {
    expect(plainName('detail_2', '', 4)).toBe('Shot 4');
  });
});

describe('spellingFor and localiseSpelling: the person\'s own spelling, else Australian and British', () => {
  it('follows American spelling only when the person\'s own words use it', () => {
    expect(spellingFor('Our harbor cafe, gray walls, open daily.')).toBe('us');
    expect(spellingFor('Our harbour cafe, grey walls, open daily.')).toBe('uk');
  });

  it('defaults to Australian and British spelling when the words do not decide it', () => {
    expect(spellingFor('A bakery on Hill Street.')).toBe('uk');
  });

  it('changes American words to British ones, keeping capitals, and leaves the rest alone', () => {
    expect(localiseSpelling('Harbor views in gray light. Color is our flavor.', 'uk')).toBe('Harbour views in grey light. Colour is our flavour.');
    expect(localiseSpelling('Harbour views', 'uk')).toBe('Harbour views');
    expect(localiseSpelling('Harbor views', 'us')).toBe('Harbor views');
  });

  it('changes British words to American ones when the person writes that way', () => {
    expect(localiseSpelling('Colour and flavour', 'us')).toBe('Color and flavor');
  });
});
