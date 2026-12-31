import { describe, expect, it } from 'vitest';
import { isGenericTitle, splitPage } from '../codesignSlides';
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

  it('gives a stat its first sentence and passes the rest on to the next board', () => {
    const page: Page = { title: 'Demand', blocks: [{ type: 'stat', value: '40', label: 'Families on Waiting List' }, { type: 'text', text: 'All live within walking distance.' }, { type: 'bullets', items: items(3) }] };
    const boards = splitPage(page, 1, 'Garden');
    expect(boards[0]!.page.blocks.map((b) => b.type)).toEqual(['stat', 'text']);
    expect(boards.at(-1)!.page.blocks.map((b) => b.type)).toEqual(['bullets']);
  });

  it('keeps a long sentence beside a stat off the figure board, so the figure takes only what its layout holds', () => {
    const long = 'Strong local interest demonstrates clear community need for accessible green space and food-growing opportunities across the street.';
    const page: Page = { title: 'Demand', blocks: [{ type: 'stat', value: '40', label: 'Families on Waiting List' }, { type: 'text', text: long }] };
    const boards = splitPage(page, 1, 'Garden');
    expect(boards[0]!.page.blocks.map((b) => b.type)).toEqual(['stat']);
    expect(boards.at(-1)!.page.blocks).toEqual([{ type: 'text', text: long }]);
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
