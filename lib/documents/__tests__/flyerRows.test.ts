import { describe, expect, it } from 'vitest';
import { forgiveDocument } from '../forgiving';
import { posterBoxes } from '../layout';
import { FLYER_PAPER } from '../posterFit';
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
