import { describe, expect, it } from 'vitest';
import { forgiveDocument, forgiveReplacement } from '../forgiving';
import { posterBoxes } from '../layout';
import { fitPoster, FLYER_PAPER } from '../posterFit';
import type { Block, DocumentModel } from '../model';
import { themeFor } from '../themes';

/** Invented open day: the date, time and place as rows of a small table, the way a model often sends them. */
function flyer(blocks: Block[]): DocumentModel {
  return { kind: 'poster', title: 'Garden Open Day', theme: 'field', pages: [{ title: 'Garden Open Day', blocks }] };
}

const dateTimePlace = (): Block => ({
  type: 'table',
  header: ['Detail', 'Info'],
  rows: [
    ['Date', 'Saturday 14 February 2027'],
    ['Time', '9:00 AM'],
    ['Location', 'Ellery Street Community Garden'],
  ],
});

const blocksOf = (doc: DocumentModel): Block[] => (forgiveDocument(doc) as DocumentModel).pages![0]!.blocks;

describe('a flyer table of date, time and place rows', () => {
  it('moves date, time and place out of the table into lines under the title', () => {
    const blocks = blocksOf(flyer([{ type: 'text', text: 'Join us for a community open day.' }, dateTimePlace()]));
    expect(blocks.some((b) => b.type === 'table')).toBe(false);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toEqual(expect.arrayContaining(['Saturday 14 February 2027', '9:00 AM', 'Ellery Street Community Garden']));
  });

  it('sets figures labelled Date, Time and Location as lines too, and leaves any other figure', () => {
    const stat = (label: string, value: string): Block => ({ type: 'stat', label, value });
    const blocks = blocksOf(flyer([stat('Date', 'Saturday 14 February 2027'), stat('Starts', '9:00 AM'), stat('Ends', '12 noon'), stat('Location', 'Ellery Street Community Garden'), stat('Plots free', '12')]));
    expect(blocks).toEqual([
      ...['Saturday 14 February 2027', '9:00 AM to 12 noon', 'Ellery Street Community Garden'].map((text) => ({ type: 'text', text })),
      stat('Plots free', '12'),
    ]);
  });

  it('keeps the table with its other rows when one row is something else', () => {
    const blocks = blocksOf(flyer([{ type: 'table', header: ['Detail', 'Info'], rows: [['Date', 'Saturday 14 February 2027'], ['Parking', 'Behind the shed']] }]));
    const table = blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table');
    expect(table?.rows).toEqual([['Parking', 'Behind the shed']]);
    expect(table?.header).toEqual(['Detail', 'Info']);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toContain('Saturday 14 February 2027');
  });

  it('leaves other tables, such as plots and prices, as tables', () => {
    const plots: Block = { type: 'table', header: ['Plot Type', 'Size', 'Fee'], rows: [['Standard', '3 m x 3 m', '$40']] };
    const blocks = blocksOf(flyer([plots]));
    expect(blocks).toEqual([plots]);
  });

  it('draws every value of the moved rows on the flyer', () => {
    const doc = forgiveDocument(flyer([dateTimePlace()])) as DocumentModel;
    const { boxes } = posterBoxes(doc.pages![0]!, themeFor('field'), FLYER_PAPER);
    for (const value of ['Saturday 14 February 2027', '9:00 AM', 'Ellery Street Community Garden']) expect(boxes.some((b) => b.text === value)).toBe(true);
  });

  it('sets the date as the largest thing after the title', () => {
    const doc = forgiveDocument(flyer([{ type: 'text', text: 'Join us for a community open day.' }, { type: 'bullets', items: ['Guided tours', 'Seed swap'] }, dateTimePlace()])) as DocumentModel;
    const { boxes } = posterBoxes(doc.pages![0]!, themeFor('field'), FLYER_PAPER);
    const title = boxes[0]!;
    const when = boxes.filter((b) => b.text === 'Saturday 14 February 2027' || b.text === '9:00 AM');
    const rest = boxes.filter((b) => b !== title && !when.includes(b) && b.text);
    expect(when).toHaveLength(2);
    for (const w of when) for (const r of rest) expect(w.size).toBeGreaterThan(r.size);
    expect(when[0]!.size).toBeLessThan(title.size);
  });

  it('does not change a table in a report', () => {
    const report: DocumentModel = { kind: 'report', title: 'Garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [dateTimePlace()] }] };
    expect(blocksOf(report)).toEqual([dateTimePlace()]);
  });

  it('moves a date or time held in the header row, and keeps every value', () => {
    const doc = forgiveDocument(flyer([{ type: 'table', header: ['Date', 'Saturday 14 February 2027'], rows: [['Time', '9:00 AM'], ['Location', 'Ellery Street Community Garden']] }])) as DocumentModel;
    const blocks = doc.pages![0]!.blocks;
    expect(blocks.some((b) => b.type === 'table')).toBe(false);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toEqual(expect.arrayContaining(['Saturday 14 February 2027', '9:00 AM', 'Ellery Street Community Garden']));
  });

  it('gives the table left a header of its own when the header row moved', () => {
    const doc = forgiveDocument(flyer([{ type: 'table', header: ['Date', 'Saturday 14 February 2027'], rows: [['Time', '9:00 AM'], ['Parking', 'Behind the shed'], ['Entry', 'Free']] }])) as DocumentModel;
    const table = doc.pages![0]!.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table');
    expect(table?.header).toEqual(['Parking', 'Behind the shed']);
    expect(table?.rows).toEqual([['Entry', 'Free']]);
  });

  it('uses Detail and Information as the header when the first row left holds a fact of its own', () => {
    const doc = forgiveDocument(flyer([{ type: 'table', header: ['Date', 'Saturday 14 February 2027'], rows: [['Doors', 'Open from 9 AM'], ['Entry', 'Free'], ['Parking', 'Behind the shed']] }])) as DocumentModel;
    const table = doc.pages![0]!.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table');
    expect(table?.header).toEqual(['Detail', 'Information']);
    expect(table?.rows).toEqual([['Doors', 'Open from 9 AM'], ['Entry', 'Free'], ['Parking', 'Behind the shed']]);
  });

  it('keeps the meaning of a start and an end time', () => {
    const both = forgiveDocument(flyer([{ type: 'table', header: ['Detail', 'Info'], rows: [['Starts', '9 AM'], ['Ends', '3 PM']] }])) as DocumentModel;
    const texts = both.pages![0]!.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toContain('9 AM to 3 PM');
    const end = forgiveDocument(flyer([{ type: 'table', header: ['Detail', 'Info'], rows: [['Ends', '3 PM']] }])) as DocumentModel;
    expect(end.pages![0]!.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))).toContain('Ends 3 PM');
  });

  it('keeps a header that is itself a fact as a line when every row moved', () => {
    const doc = forgiveDocument(flyer([{ type: 'table', header: ['Bring', 'Gloves'], rows: [['Date', 'Saturday 14 February 2027'], ['Time', '9:00 AM']] }])) as DocumentModel;
    const blocks = doc.pages![0]!.blocks;
    expect(blocks.some((b) => b.type === 'table')).toBe(false);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toEqual(expect.arrayContaining(['Bring: Gloves', 'Saturday 14 February 2027', '9:00 AM']));
  });

  it('drops a header that only names the columns when every row moved', () => {
    const doc = forgiveDocument(flyer([{ type: 'table', header: ['Detail', 'Information'], rows: [['Date', 'Saturday 14 February 2027'], ['Time', '9:00 AM']] }])) as DocumentModel;
    const blocks = doc.pages![0]!.blocks;
    expect(blocks.some((b) => b.type === 'table')).toBe(false);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).not.toEqual(expect.arrayContaining(['Detail: Information']));
    expect(texts).toEqual(expect.arrayContaining(['Saturday 14 February 2027', '9:00 AM']));
  });
});

describe('a full flyer whose date sits in a table', () => {
  // The real one from a live trial (31 Dec 2026): with the date set large it no longer fitted, and the file was refused.
  const full = flyer([
    { type: 'text', text: 'Join us for a community open day. Tour plots, meet gardeners, sign up for your own plot.' },
    dateTimePlace(),
    { type: 'heading', text: "What's Happening" },
    { type: 'bullets', items: ['Guided tours every 30 min', 'Seed swap: bring packets', 'Composting demo 10:00 AM', "Kids' planting corner", 'Morning tea provided'] },
    { type: 'heading', text: 'Plot Sign-Up' },
    { type: 'text', text: '2027 season plots available. Standard 3 m by 3 m, $40 a year (water and tools included).' },
    { type: 'table', header: ['Plot type', 'Size', 'Fee', 'Available'], rows: [['Standard', '3 m × 3 m', '$40', '12'], ['Raised bed', '2 m × 1 m', '$30', '6'], ['Accessible', '1 m × 2 m', '$30', '4']] },
    { type: 'text', text: 'Sign up: email garden@example.org or scan the code at the sign-up table. First come, first served.' },
    { type: 'text', text: 'Garden Committee | garden@example.org | 0400 000 000' },
  ]);

  it('fits, keeps every line, and still has the date as the largest words after the title', () => {
    const doc = forgiveDocument(full) as DocumentModel;
    const page = doc.pages![0]!;
    const fit = fitPoster(page, themeFor('field'), FLYER_PAPER);
    expect(fit.fits).toBe(true);
    const words = fit.boxes.filter((b) => b.text);
    const date = words.find((b) => b.text === 'Saturday 14 February 2027')!;
    const others = words.filter((b) => b.text !== page.title && b.text !== '9:00 AM' && b !== date);
    expect(date.size).toBeGreaterThan(Math.max(...others.map((b) => b.size)));
    expect(new Set(words.map((b) => b.block).filter((b) => b !== undefined)).size).toBe(page.blocks.length);
  });
});

describe('a flyer whose date is a heading of its own', () => {
  // The real one from a live trial (31 Dec 2026): the date was left out as a heading with nothing under it, and the title ran off the page.
  const page = {
    title: 'Open Day Flyer',
    blocks: [
      { type: 'heading', text: 'Garden Open Day' },
      { type: 'text', text: 'Join us for a community garden open day.' },
      { type: 'heading', text: '📅 Saturday 14 February 2027 • 9:00 AM' },
      { type: 'heading', text: '📍 Ellery Street Community Garden' },
      { type: 'text', text: 'Activities:\n• Guided tours\n• Morning tea' },
    ],
  };

  it('keeps the date, set large, and turns a list typed into the words into a real list', () => {
    for (const read of [(forgiveDocument({ kind: 'poster', title: 'Garden Open Day', theme: 'field', pages: [page] }) as DocumentModel).pages![0]!, forgiveReplacement(page, 'poster') as NonNullable<DocumentModel['pages']>[number]]) {
      const { boxes } = fitPoster(read, themeFor('field'), FLYER_PAPER);
      const date = boxes.find((b) => b.text.includes('14 February 2027'))!;
      expect(date.tone).toBe('accent');
      expect(date.text).toBe('Saturday 14 February 2027 • 9:00 AM');
      expect(read.blocks).toContainEqual({ type: 'bullets', items: ['Guided tours', 'Morning tea'] });
      expect(read.blocks).toContainEqual({ type: 'text', text: 'Activities:' });
    }
  });

  it('is titled with the event, not with the word for the paper', () => {
    const read = forgiveDocument({ kind: 'poster', title: 'Garden Open Day', theme: 'field', pages: [page] }) as DocumentModel;
    expect(read.pages![0]!.title).toBe('Garden Open Day');
    expect(read.pages![0]!.blocks.some((b) => b.type === 'heading' && b.text === 'Garden Open Day')).toBe(false);
    // A title of its own stays, and so does the event's name under it.
    const own = forgiveDocument({ kind: 'poster', title: 'Garden Open Day', theme: 'field', pages: [{ ...page, title: 'Come and dig' }] }) as DocumentModel;
    expect(own.pages![0]!.title).toBe('Come and dig');
    expect(own.pages![0]!.blocks[0]).toMatchObject({ type: 'heading', text: 'Garden Open Day' });
  });

  it('sizes a short title by how wide bold capitals really are', () => {
    const { boxes } = posterBoxes({ title: 'Open Day Flyer', blocks: [{ type: 'text', text: 'x' }] }, themeFor('field'), FLYER_PAPER);
    const title = boxes[0]!;
    // "Open Day" in bold Georgia is 4.97 em wide: it must fit its line, or the title is drawn on more lines than its box has.
    const lines = Math.round((title.h - 0.2) / ((title.size * 1.2) / 72));
    if (lines < 3) expect((title.size * 4.97) / 72).toBeLessThanOrEqual(title.w);
  });

  it('a report keeps a lone heading that holds a number, as words', () => {
    const doc = forgiveDocument({ kind: 'report', title: 'T', pages: [{ blocks: [{ type: 'heading', text: 'Closes 12 March' }, { type: 'heading', text: 'Costs' }, { type: 'text', text: 'x' }] }] }) as DocumentModel;
    expect(doc.pages![0]!.blocks[0]).toEqual({ type: 'text', text: 'Closes 12 March' });
  });
});
