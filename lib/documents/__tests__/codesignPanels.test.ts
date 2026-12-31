import { describe, expect, it } from 'vitest';
import { slidePlans } from '../codesignSlides';
import type { Page } from '../model';

/** Invented page with two facts and nothing else to show. */
const page: Page = { title: 'Costs', blocks: [{ type: 'text', text: 'Beds: 7200' }, { type: 'text', text: 'Tank: 2400' }] };

describe('a slide of words', () => {
  it('is drawn as one point first, with every line and no colour panel', () => {
    const plans = slidePlans(page, 1, 'Site facts (invented)');
    expect(plans[0]).toEqual({ layout: 'slide-statement', content: { title: 'Costs', lead: 'Beds: 7200\nTank: 2400' } });
  });

  it('never calls a slide number a section number', () => {
    const shown = JSON.stringify(slidePlans(page, 11, 'Site facts (invented)'));
    expect(shown).not.toMatch(/section 12|"12"/i);
  });

  it('gives the colour panel of a page with only a title the deck name, never an empty panel', () => {
    const plans = slidePlans({ title: 'Costs', blocks: [] }, 1, 'Site facts (invented)');
    const edge = plans.find((p) => p.layout === 'slide-colour-edge');
    expect(edge).toBeDefined();
    const content = edge!.content as { meta: string };
    expect(plans[0]).toBe(edge);
    expect(content.meta.trim()).toBe('Site facts (invented)');
  });
});
