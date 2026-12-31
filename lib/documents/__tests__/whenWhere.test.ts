import { describe, expect, it } from 'vitest';
import { whenWhere } from '../whenWhere';
import type { Page } from '../model';

const garden: Page = { title: 'Ellery Street Garden Open Day', blocks: [
  { type: 'text', text: 'Saturday 14 February 2027 \u2022 9:00 AM' },
  { type: 'text', text: 'Join us for a community garden open day! Explore the plots, meet fellow gardeners.' },
  { type: 'bullets', items: ['Garden tours every hour', 'Plot sign-up on site'] },
  { type: 'text', text: 'Ellery Street Community Garden, 12 Ellery Street' },
  { type: 'text', text: 'Email: garden@example.org | Phone: 0400 123 456' },
] };

describe('whenWhere', () => {
  it('finds the date and the time, each kept whole', () => {
    const w = whenWhere(garden);
    expect(w.when).toEqual(['Saturday 14 February 2027', '9:00 AM']);
  });

  it('finds the place from its street address', () => {
    expect(whenWhere(garden).where).toEqual(['Ellery Street Community Garden, 12 Ellery Street']);
  });

  it('finds the call to act and the contact details, not the time', () => {
    const w = whenWhere(garden);
    expect(w.take).toContain('Plot sign-up on site');
    expect(w.take).toContain('Join us for a community garden open day!');
    expect(w.take).toContain('Email: garden@example.org');
    expect(w.take).toContain('Phone: 0400 123 456');
  });

  it('reads a location row of a table as the place and a date row as the when', () => {
    const page: Page = { blocks: [{ type: 'table', header: ['Detail', 'Info'], rows: [['Date', '14 Feb 2027'], ['Location', 'Community hall'], ['Entry', 'Free entry']] }] };
    const w = whenWhere(page);
    expect(w.when).toEqual(['Date: 14 Feb 2027']);
    expect(w.where).toEqual(['Community hall']);
    expect(w.take).toEqual(['Entry: Free entry']);
  });

  it('reads a price and a figure as take-part lines', () => {
    const page: Page = { blocks: [{ type: 'text', text: 'Cakes are $3 each, cash only.' }, { type: 'stat', value: '$40', label: 'per season' }] };
    expect(whenWhere(page).take).toEqual(['Cakes are $3 each, cash only.', '$40 per season']);
  });

  it('does not take a word that only looks like a day as a date', () => {
    const page: Page = { blocks: [{ type: 'text', text: 'Satisfy your garden needs with seeds.' }] };
    expect(whenWhere(page).when).toEqual([]);
  });

  it('gives a page with no date, time or place empty lists, and its words as the lead', () => {
    const page: Page = { blocks: [{ type: 'text', text: 'A quiet garden with a view.' }] };
    expect(whenWhere(page)).toEqual({ when: [], where: [], take: [], details: [], lead: ['A quiet garden with a view.'] });
  });

  it('keeps a programme item with a time as a detail, not as the when', () => {
    const page: Page = { blocks: [{ type: 'bullets', items: ['7:00 pm  The Lantern Band', '8:00 pm  Mira Solo'] }] };
    const w = whenWhere(page);
    expect(w.when).toEqual([]);
    expect(w.details).toEqual(['7:00 pm  The Lantern Band', '8:00 pm  Mira Solo']);
  });

  it('turns a table row that names no date, place or price into a detail', () => {
    const page: Page = { blocks: [{ type: 'table', header: ['Detail', 'Info'], rows: [['Includes', 'Water access & communal tools'], ['Plot size', '3 m \u00D7 3 m']] }] };
    expect(whenWhere(page).details).toEqual(['Includes: Water access & communal tools', 'Plot size: 3 m \u00D7 3 m']);
  });
});
