import { describe, expect, it } from 'vitest';
import { slidePlans } from '../codesignSlides';
import type { Page } from '../model';

/** Invented page with two facts and no kicker, so the plan that uses the colour panel has nothing else to show. */
const page: Page = { title: 'Site facts', blocks: [{ type: 'text', text: 'Beds: 7200' }, { type: 'text', text: 'Tank: 2400' }] };

describe('the colour panel of a slide has real words', () => {
  it('gives the colour-edge slide a section number and the deck name, never an empty panel', () => {
    const plans = slidePlans(page, 1, 'Site facts (invented)');
    const edge = plans.find((p) => p.layout === 'slide-colour-edge');
    expect(edge).toBeDefined();
    const content = edge!.content as { kicker: string; meta: string };
    expect(content.kicker.trim()).toBe('Section 2');
    expect(content.meta.trim()).toBe('Site facts (invented)');
  });
});
