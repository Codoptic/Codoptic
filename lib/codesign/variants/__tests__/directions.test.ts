import { describe, expect, it } from 'vitest';
import { changesOf, conflictWords, directionNames, fits, locksOf, parseNames, planDirections } from '../directions';
import { isPaidProvider } from '../cost';

/** Twelve ordinary requests: each names what it holds, and every direction the plan gives must go with it. */
const REQUESTS: Array<{ text: string; holds: string }> = [
  { text: 'a calm page for our spring sale', holds: 'calm' },
  { text: 'Make the hero quieter and softer, please', holds: 'calm' },
  { text: 'A simple landing page for the app, nothing loud', holds: 'calm' },
  { text: 'keep our blue and give me options for the pricing page', holds: 'colour' },
  { text: 'Same colours as the brand, but a new layout', holds: 'colour' },
  { text: 'keep the font and try three layouts for the menu', holds: 'type' },
  { text: 'Keep the grid and vary the hero image', holds: 'layout' },
  { text: 'three options for this page', holds: 'none' },
  { text: 'give me a bolder headline for the poster', holds: 'none' },
  { text: 'a gentle and subtle welcome card', holds: 'calm' },
  { text: 'keep our colours, same type, and go calm', holds: 'colour' },
  { text: 'Show me a few versions of the booking form', holds: 'none' },
];

describe('no direction goes against the request', () => {
  for (const { text } of REQUESTS) {
    it(`"${text}": the fixed plan and a hostile model reply both stay within it`, async () => {
      const fixed = await planDirections(text, 6, null);
      for (const name of fixed.names) expect(fits(name, text), `${name} against "${text}"`).toBe(true);
      // A model that names the loud and the colour directions anyway: every name it gives that goes against the request is replaced.
      const hostile = await planDirections(text, 6, async () => 'High contrast\nBold type\nBlue sky\nCalm and wide\nPicture first\nQuiet grid');
      for (const name of hostile.names) expect(fits(name, text), `${name} against "${text}"`).toBe(true);
      expect(new Set(hostile.names).size).toBe(hostile.names.length);
    });
  }

  it('a calm request never gets High contrast', () => {
    expect(conflictWords('High contrast', 'a calm page')).not.toBeNull();
    expect(directionNames(6, [], 'a calm page')).not.toContain('High contrast');
  });

  it('keep our blue never gets another colour', () => {
    const request = 'keep our blue and give me options';
    expect(locksOf(request).colour).toBe(true);
    expect(conflictWords('High contrast', request)).not.toBeNull();
    expect(conflictWords('Blue sky', request)).not.toBeNull();
    expect(conflictWords('Calm and wide', request)).toBeNull();
  });

  it('a colour word alone does not hold a colour: the request must also say to keep it', () => {
    expect(locksOf('a blue banner').colour).toBe(false);
    expect(fits('High contrast', 'a blue banner')).toBe(true);
  });

  it('a name the person typed that goes against the request is refused in words', () => {
    expect(conflictWords('High contrast', 'a calm page')).toMatch(/calm/);
  });

  it('the names the person gave are used when they fit, and the rest come from the list', () => {
    const names = directionNames(3, ['Ocean', 'High contrast'], 'a calm page');
    expect(names[0]).toBe('Ocean');
    expect(names).not.toContain('High contrast');
    expect(new Set(names).size).toBe(3);
  });

  it('changesOf reads what a name changes', () => {
    expect(changesOf('Bold type')).toMatchObject({ type: true, loud: true });
    expect(changesOf('Quiet grid')).toMatchObject({ layout: true, loud: false });
  });
});

describe('the model step', () => {
  it('uses the names the model gives when they fit', async () => {
    const plan = await planDirections('a calm page', 2, async () => '1. Soft paper\n2. Open space');
    expect(plan).toEqual({ names: ['Soft paper', 'Open space'], source: 'model' });
  });

  it('a model that is slow is not waited for: the fixed list is used after the limit', async () => {
    const started = Date.now();
    const plan = await planDirections('a calm page', 3, () => new Promise<string>(() => undefined), 50);
    expect(plan.source).toBe('fixed');
    expect(plan.names).toEqual(directionNames(3, [], 'a calm page'));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a model that fails gives the fixed list', async () => {
    const plan = await planDirections('a calm page', 2, async () => {
      throw new Error('down');
    });
    expect(plan.source).toBe('fixed');
  });

  it('parses a reply into short names', () => {
    expect(parseNames('- "Calm"\n\n2) Bold type.\nthis line has far too many words in it to be a name', 3)).toEqual(['Calm', 'Bold type']);
  });
});

describe('paid models are asked first', () => {
  it('a paid provider is asked; a free or local one is not', () => {
    expect(isPaidProvider('openai')).toBe(true);
    expect(isPaidProvider('anthropic')).toBe(true);
    expect(isPaidProvider('freerouter')).toBe(false);
    expect(isPaidProvider('local')).toBe(false);
    expect(isPaidProvider(undefined)).toBe(false);
  });
});
