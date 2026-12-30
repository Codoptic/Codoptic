import { describe, expect, it } from 'vitest';
import { foldNotePages } from '../codesignSlides';
import type { Page } from '../model';

/** Invented pages: the second has only speaker notes, so it must not become a slide. */
const pages: Page[] = [
  { title: 'Site facts', blocks: [{ type: 'text', text: 'Beds: 7200' }], notes: 'Say the bed count first.' },
  { title: 'Notes', blocks: [], notes: 'Ask the council about the fence.' },
  { title: 'Costs', blocks: [{ type: 'text', text: 'Tank: 2400' }] },
];

describe('a page with only speaker notes', () => {
  it('is not a slide: its words go into the notes of the slide before it', () => {
    const out = foldNotePages(pages);
    expect(out.map((p) => p.title)).toEqual(['Site facts', 'Costs']);
    expect(out[0]!.notes).toContain('Say the bed count first.');
    expect(out[0]!.notes).toContain('Ask the council about the fence.');
  });

  it('goes to the slide after it when it comes first, so no words are lost', () => {
    const out = foldNotePages([{ title: 'Notes', blocks: [], notes: 'Open with the budget.' }, { title: 'Costs', blocks: [{ type: 'text', text: 'Tank: 2400' }] }]);
    expect(out).toHaveLength(1);
    expect(out[0]!.notes).toContain('Open with the budget.');
  });
});

describe('a page titled Notes with nothing under it', () => {
  it('is not a slide either', () => {
    const out = foldNotePages([{ title: 'Costs', blocks: [{ type: 'text', text: 'Tank: 2400' }] }, { title: 'Notes', blocks: [{ type: 'text', text: '' }] }]);
    expect(out.map((p) => p.title)).toEqual(['Costs']);
  });
});
