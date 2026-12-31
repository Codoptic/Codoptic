import { describe, expect, it } from 'vitest';
import { isGenericTitle, slidePlans, splitPage } from '../codesignSlides';
import type { Page } from '../model';

const items = (n: number) => Array.from({ length: n }, (_, i) => `Invented item ${i + 1} for the plan`);

describe('a generic first title', () => {
  it('is recognised for the words a cover would not name', () => {
    for (const title of ['Project Overview', 'Overview', 'Introduction', 'Welcome', 'About the project', 'Summary']) expect(isGenericTitle(title)).toBe(true);
  });
  it('is not taken for a title that names its subject', () => {
    for (const title of ['Demand & Need', 'Funding Status', 'Overview of the garden budget', undefined]) expect(isGenericTitle(title)).toBe(false);
  });
});

describe('a deck page is split into boards that each take one layout', () => {
  it('keeps words and a list of six or fewer on one board, so the page is one full slide', () => {
    const page: Page = { title: 'Demand & Need', blocks: [{ type: 'text', text: 'Strong local interest.' }, { type: 'bullets', items: items(3) }] };
    const boards = splitPage(page, 1, 'Garden');
    expect(boards).toHaveLength(1);
    expect(boards[0]!.page.blocks).toEqual(page.blocks);
    expect(boards[0]!.continued).toBe(false);
  });

  it('splits words from a list of more than six, so each list board holds at most six rows', () => {
    const page: Page = { title: 'Next steps', blocks: [{ type: 'text', text: 'Words.' }, { type: 'bullets', items: items(7) }] };
    const boards = splitPage(page, 2, 'Garden');
    expect(boards.length).toBeGreaterThan(1);
    expect(boards[0]!.page.blocks.map((b) => b.type)).toEqual(['text']);
  });

  it('cuts a list of more than six items into boards of six or fewer', () => {
    const page: Page = { title: 'Next steps', blocks: [{ type: 'text', text: 'Three things first.' }, { type: 'bullets', items: items(8) }] };
    const lists = splitPage(page, 2, 'Garden').filter((b) => b.page.blocks.some((x) => x.type === 'bullets'));
    const sizes = lists.map((b) => (b.page.blocks[0] as { items: string[] }).items.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(6);
    expect(sizes.reduce((n, k) => n + k, 0)).toBe(8);
  });

  it('keeps one figure, its words and a short list on one board', () => {
    const page: Page = { title: 'Demand', blocks: [{ type: 'heading', text: 'Community demand' }, { type: 'stat', value: '40', label: 'Families on Waiting List' }, { type: 'text', text: 'All live within walking distance.' }, { type: 'bullets', items: items(3) }] };
    expect(splitPage(page, 1, 'Garden')).toHaveLength(1);
    const plan = slidePlans(page, 1, 'Garden')[0]!;
    expect(plan.layout).toBe('slide-words-list');
    expect(plan.content).toMatchObject({ kicker: 'Community demand', figure: { value: '40', label: 'Families on Waiting List' }, lead: 'All live within walking distance.', items: items(3) });
  });

  it('puts two to four figures and their words on one board, and a list after them', () => {
    const figures = ['214', '38', '$6,480'].map((value) => ({ type: 'stat' as const, value, label: 'An invented label' }));
    const boards = splitPage({ title: 'The year', blocks: [...figures, { type: 'text', text: 'A good year.' }, { type: 'bullets', items: items(3) }] }, 1, 'Club');
    expect(boards.map((b) => b.page.blocks.map((x) => x.type))).toEqual([['text', 'stat', 'stat', 'stat'], ['bullets']]);
    expect(slidePlans(boards[0]!.page, 1, 'Club')[0]).toMatchObject({ layout: 'slide-figures', content: { lead: 'A good year.', facts: [{ value: '214' }, { value: '38' }, { value: '$6,480' }] } });
  });

  it('gives words too long to stand beside a list a board of their own, and loses none', () => {
    const long = 'Strong local interest demonstrates clear need. '.repeat(9).trim();
    const boards = splitPage({ title: 'Demand', blocks: [{ type: 'stat', value: '40', label: 'Families' }, { type: 'text', text: long }, { type: 'bullets', items: items(3) }] }, 1, 'Garden');
    expect(boards.map((b) => b.page.blocks.map((x) => x.type))).toEqual([['stat'], ['text'], ['bullets']]);
  });

  it('sets a sub-heading above the title, and a second one among the words', () => {
    const page: Page = { title: 'Costs', blocks: [{ type: 'heading', text: 'Garden' }, { type: 'heading', text: 'What we need' }, { type: 'heading', text: 'And when' }, { type: 'text', text: 'By May.' }] };
    const plan = slidePlans(page, 1, 'Garden').find((p) => p.layout === 'slide-colour-edge')!;
    expect(plan.content).toMatchObject({ kicker: 'What we need', lead: 'And when\nBy May.' });
  });

  it('leaves a page of one kind of content whole', () => {
    const page: Page = { title: 'Words', blocks: [{ type: 'text', text: 'Only words here.' }] };
    expect(splitPage(page, 1, 'Garden')).toHaveLength(1);
  });
});

describe('the cover of a deck', () => {
  it('drops a generic title and shows the document title with the words of the page', () => {
    const page: Page = { title: 'Project Overview', blocks: [{ type: 'text', text: 'A council-supported garden on Ellery Street.' }] };
    const boards = splitPage(page, 0, 'Ellery Street Community Garden');
    expect(boards).toHaveLength(1);
    expect(boards[0]!.page.title).toBe('Ellery Street Community Garden');
    expect(boards[0]!.page.blocks).toEqual([{ type: 'text', text: 'A council-supported garden on Ellery Street.' }]);
  });

  it('moves a list off a generic cover onto the board after it, not into the notes', () => {
    const page: Page = { title: 'Overview', blocks: [{ type: 'text', text: 'Opening words.' }, { type: 'bullets', items: items(3) }] };
    const boards = splitPage(page, 0, 'Garden');
    expect(boards[0]!.page.title).toBe('Garden');
    expect(boards.at(-1)!.page.blocks).toEqual([{ type: 'bullets', items: items(3) }]);
    expect(boards.at(-1)!.continued).toBe(true);
  });

  it('keeps a cover whose title names its subject as it is', () => {
    const page: Page = { title: 'Garden plan', blocks: [{ type: 'text', text: 'Words.' }] };
    expect(splitPage(page, 0, 'Garden')[0]!.page.title).toBe('Garden plan');
  });
});
