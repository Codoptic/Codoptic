import { describe, expect, it } from 'vitest';
import { pagesAsked } from '../pageCount';

describe('pagesAsked: the page count the person wrote', () => {
  it('reads slides for a deck, and never a page as a slide', () => {
    expect(pagesAsked('Make a six-slide deck for the council', 'slide')).toBe(6);
    expect(pagesAsked('a one page summary', 'slide')).toBeUndefined();
    expect(pagesAsked('Make a six-slide deck')).toBeUndefined();
  });

  it('reads digits and words before "page" or "pages"', () => {
    expect(pagesAsked('Please make a 4 page report')).toBe(4);
    expect(pagesAsked('a four-page report on the garden')).toBe(4);
    expect(pagesAsked('three pages, plain')).toBe(3);
  });

  it('reads "a page" and "a one-page" as one page', () => {
    expect(pagesAsked('just a page on the budget')).toBe(1);
    expect(pagesAsked('a one-page summary')).toBe(1);
  });

  it('says nothing when the person named no count', () => {
    expect(pagesAsked('write a report on the garden')).toBeUndefined();
    expect(pagesAsked('')).toBeUndefined();
    expect(pagesAsked('see page 2 of the attachment')).toBeUndefined();
  });

  it('says nothing when the person named two different counts', () => {
    expect(pagesAsked('a 2 page draft, then a 4 page final')).toBeUndefined();
  });
});
