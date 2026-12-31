import { checkDocument } from '../check';
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMakeDocument, type PageLook } from '../tool';
import { forgiveDocument, forgivePage } from '../forgiving';

const nothingDrawn: PageLook = async () => ({ pictures: [], partial: 'not drawn in this test' });
const plan = { kind: 'report', title: 'Garden note', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented words.' }] }] };

describe('make_document takes what a small model sends, read as the names it means', () => {
  it('reads a document that arrives as a JSON string', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const out = await runMakeDocument({ action: 'create', name: 'Note', document: JSON.stringify(plan) }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Note.docx');
  });

  it('reads the words of a text block sent as content', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const doc = { ...plan, pages: [{ title: 'One', blocks: [{ type: 'text', content: 'Invented words, sent as content.' }] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Content', document: doc }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
  });

  it('reads sheet columns sent as plain names, and a formula with a leading equals sign', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const sheet = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{ name: 'Budget', columns: ['Item', 'Cost'], rows: [['Beds', 600], ['Tank', 2400], ['Total', { formula: '=SUM(B2:B3)' }]] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Budget', document: sheet }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Budget.xlsx');
  });

  it('changes a page when the name is given without its extension', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const made = await runMakeDocument({ action: 'create', name: 'Note', document: plan }, folder, nothingDrawn);
    expect(made.failed).toBeFalsy();
    const out = await runMakeDocument({ action: 'change', name: 'Note', page: 1, replacement: { title: 'One', blocks: [{ type: 'text', text: 'Changed.' }] } }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
  });

  it('says that a sheet takes columns and rows when it is sent as cells', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const sheet = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{ name: 'Budget', cells: [{ cell: 'A1', value: 'Item' }] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Cells', document: sheet }, folder, nothingDrawn);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/columns and rows/);
  });

  it('reads a JSON document that is missing its last closing brackets', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const text = JSON.stringify(plan).replace(/\}$/, '');
    const out = await runMakeDocument({ action: 'create', name: 'Closed', document: text }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
  });

  it('wraps a sheet whose columns and rows sit at the top level, and names a sheet that has no name', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const flat = { kind: 'sheet', title: 'Garden budget', theme: 'plain', columns: ['Item', 'Cost'], rows: [['Beds', 600], ['Total', { formula: '=SUM(B2:B2)' }]] };
    const out = await runMakeDocument({ action: 'create', name: 'Flat', document: flat }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Flat.xlsx');
  });

  it('takes kind and theme from the call when the document text leaves them out', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'fgv-'));
    const body = JSON.stringify({ title: 'Garden brief', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented words.' }] }] });
    const out = await runMakeDocument({ action: 'create', name: 'Brief', kind: 'report', theme: 'field', document: body }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Brief.docx');
  });

  it('drops a first heading that only repeats the page title', () => {
    const page = { title: 'Ellery Street Garden Brief', blocks: [{ type: 'heading', text: 'Ellery Street Garden Brief' }, { type: 'text', text: 'Invented words.' }] };
    const out = forgivePage(page) as { blocks: { type: string }[] };
    expect(out.blocks.map((b) => b.type)).toEqual(['text']);
  });

  it('draws the document title once: leading headings that repeat it are dropped on the first page', () => {
    const doc = {
      kind: 'report', title: 'Grant letter', theme: 'plain',
      pages: [{ title: 'Grant letter', blocks: [{ type: 'heading', text: 'Grant letter' }, { type: 'heading', text: 'Grant letter to Grants Team' }, { type: 'text', text: 'Invented words.' }] }],
    };
    const out = forgiveDocument(doc) as { pages: { blocks: { type: string; text?: string }[] }[] };
    expect(out.pages[0]!.blocks.map((b) => b.text ?? b.type)).toEqual(['Invented words.']);
  });

  it('starts a new page only after a page that is at least about 60% full', () => {
    const short = { title: 'A', blocks: [{ type: 'text', text: 'Invented words.' }] };
    const long = { title: 'B', blocks: Array.from({ length: 30 }, (_, i) => ({ type: 'text', text: `Invented paragraph ${i} with a fair number of words to fill the page properly, and then a few more words.` })) };
    const doc = { kind: 'report', title: 'Breaks', theme: 'plain', pages: [short, { title: 'C', newPage: true, blocks: [{ type: 'text', text: 'Next.' }] }, long, { title: 'D', newPage: true, blocks: [{ type: 'text', text: 'Last.' }] }] };
    const out = forgiveDocument(doc) as { pages: { newPage?: boolean }[] };
    expect(out.pages.map((p) => p.newPage)).toEqual([undefined, undefined, undefined, true]);
  });

  it('reads a column format from its header and values when the model sets none', () => {
    const doc = {
      kind: 'sheet', title: 'Budget', theme: 'plain',
      sheets: [{ name: 'Costs', columns: ['Item', 'Unit cost', 'Share', 'Quantity'], rows: [['Beds', 600, 0.25, 12], ['Tank', 2400, 0.5, 1]] }],
    };
    const out = forgiveDocument(doc) as { sheets: { columns: { header: string; format?: string }[] }[] };
    const formats = Object.fromEntries(out.sheets[0]!.columns.map((c) => [c.header, c.format]));
    expect(formats).toEqual({ Item: undefined, 'Unit cost': 'currency', Share: 'percent', Quantity: 'number' });
  });
});

describe('sheets written the way small models write them', () => {
  const rows = [['Raised beds', 12, '$600', '$7,200'], ['Water tank', 1, '$2,400', '$2,400'], ['Seed', 1, '$1,500', '$1,500']];
  const sheetOf = (total: unknown, columns: unknown[] = ['Item', 'Quantity', 'Unit cost', 'Cost']) => forgiveDocument({ kind: 'sheet', title: 'Garden budget', sheets: [{ name: 'Budget', columns, rows: [...rows, ['Total', '', '', total]] }] }) as { sheets: { columns: { header: string; format?: string }[]; rows: unknown[][] }[] };

  it('makes amounts numbers and a written formula a formula, with or without its equals sign', () => {
    for (const total of ['=SUM(D2:D4)', 'SUM(D2:D4)', { formula: '=SUM(D2:D4)' }]) {
      const [sheet] = sheetOf(total).sheets;
      expect(sheet!.rows[0]).toEqual(['Raised beds', 12, 600, 7200]);
      expect(sheet!.rows[3]![3]).toEqual({ formula: 'SUM(D2:D4)' });
      expect(sheet!.columns.map((c) => c.format)).toEqual([undefined, 'number', 'currency', 'currency']);
    }
  });

  it('keeps phone numbers, postcodes and codes as they were written, and never shows pounds as dollars', () => {
    const out = forgiveDocument({ kind: 'sheet', title: 'People', sheets: [{ name: 'P', columns: ['Name', 'Phone', 'Postcode', 'Order', 'Fee', 'Share'], rows: [['Ana', '0400123456', '2000', '0012', '£1,250.50', '6%'], ['Ben 2', '400123456', '3000', '0013', '(£20)', '12.5%']] }] }) as { sheets: { columns: { header: string; format?: string }[]; rows: unknown[][] }[] };
    expect(out.sheets[0]!.rows).toEqual([['Ana', '0400123456', '2000', '0012', 1250.5, 0.06], ['Ben 2', '400123456', '3000', '0013', -20, 0.125]]);
    expect(out.sheets[0]!.columns[4]).toEqual({ header: 'Fee (£)', format: 'number' });
    expect(out.sheets[0]!.columns[5]!.format).toBe('percent');
  });

  it('refuses a total over cells that hold words', () => {
    const report = checkDocument({ kind: 'sheet', title: 'B', theme: 'plain', sheets: [{ name: 'B', columns: [{ header: 'A' }, { header: 'Cost' }], rows: [['x', 'about 600'], ['y', 20], ['Total', { formula: 'SUM(B2:B3)' }]] }] });
    expect(report.ok).toBe(false);
    expect(report.findings[0]!.detail).toContain('hold words ("about 600")');
  });

  it('reads a recipe sent as its fields', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'forgive-'));
    const out = await runMakeDocument({ action: 'create', name: 'Garden budget', document: { kind: 'sheet', title: 'Garden budget', recipe: { title: 'Garden budget', columns: [{ header: 'Item', type: 'text' }, { header: 'Cost', type: 'money', total: true }], rows: [['Raised beds', '$7,200'], ['Seed', '$1,500']] } } }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
  });
});

describe('pages the person counted', () => {
  const four = (more: object) => (forgiveDocument({ kind: 'report', title: 'Garden', subtitle: 'Garden', theme: 'plain', pages: ['A', 'B', 'C', 'D'].map((title) => ({ title, newPage: true, blocks: [{ type: 'text', text: 'Few words.' }] })), ...more }) as { subtitle?: string; exactPages?: boolean; pages: { newPage?: boolean }[] });

  it('does not force a page break for each section when the person asked for a count', () => {
    // Without the count, short sections share a page (the first page's own mark has no effect).
    expect(four({}).pages.slice(1).filter((p) => p.newPage)).toHaveLength(0);
    // The count never forces a break: four short sections still share one well-filled page, and the reply names the shortfall.
    const exact = four({ exactPages: true });
    expect(exact.pages.slice(1).filter((p) => p.newPage)).toHaveLength(0);
    expect(exact.exactPages).toBeUndefined();
    expect(exact.subtitle).toBeUndefined();
  });

  it('leaves a deck page the model marked as its own page alone', () => {
    const deck = forgiveDocument({ kind: 'deck', title: 'Garden', theme: 'plain', pages: ['A', 'B'].map((title) => ({ title, newPage: true, blocks: [{ type: 'text', text: 'Few words.' }] })) }) as { pages: { newPage?: boolean }[] };
    expect(deck.pages.map((p) => p.newPage)).toEqual([true, true]);
  });

  it('leaves out a heading with nothing under it, and keeps one that holds a smaller heading', () => {
    const out = forgiveDocument({ kind: 'report', title: 'T', pages: [{ blocks: [{ type: 'heading', text: 'Current status' }, { type: 'heading', text: 'Infrastructure' }, { type: 'text', text: 'x' }, { type: 'heading', text: 'Costs', level: 2 }, { type: 'heading', text: 'Beds', level: 3 }, { type: 'text', text: 'y' }] }] }) as { pages: { blocks: { text: string }[] }[] };
    expect(out.pages[0]!.blocks.map((b) => b.text)).toEqual(['Infrastructure', 'x', 'Costs', 'Beds', 'y']);
  });
});

describe('a flyer written in the shapes a small model sends', () => {
  it('reads string blocks, blocks with no type, rows as strings, and takes the title from the page', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'forgive-'));
    const document = { kind: 'poster', theme: 'field', pages: [{ title: 'Garden Open Day', blocks: [1, 'Come and see the plots.', { text: 'Sign up for a bed' }, { header: ['When', 'Detail'], type: 'table', rows: ['Date,Saturday 14 February 2027', 'Cost,$1,200', ['Time'], { When: 'Place', Detail: 'Ellery Street' }, 'Bring | gloves, a hat'] }, { type: 'bullets', text: '- Tea\n- Cake' }] }] };
    const read = forgiveDocument(document) as { title: string; pages: { blocks: { type: string; text?: string; rows?: string[][]; items?: string[] }[] }[] };
    expect(read.title).toBe('Garden Open Day');
    // The flyer's Date and Place rows are set as lines (a flyer's when and where); the other rows stay in the table.
    expect(read.pages[0]!.blocks.map((b) => b.type)).toEqual(['text', 'text', 'text', 'text', 'table', 'bullets']);
    expect(read.pages[0]!.blocks.slice(2, 4).map((b) => b.text)).toEqual(['Saturday 14 February 2027', 'Ellery Street']);
    expect(read.pages[0]!.blocks[4]!.rows).toEqual([['Cost', '$1,200'], ['Time', ''], ['Bring', 'gloves, a hat']]);
    expect(read.pages[0]!.blocks[5]!.items).toEqual(['Tea', 'Cake']);
    const out = await runMakeDocument({ action: 'create', document }, folder, nothingDrawn);
    expect(out.failed, out.text).toBeFalsy();
  });
});

describe('a slide whose table has one row', () => {
  const blockOf = (kind: string, rows: unknown[][]) => (forgiveDocument({ kind, title: 'Garden', pages: [{ title: 'Waiting', blocks: [{ type: 'table', header: ['Metric', 'Count'], rows }] }] }) as { pages: { blocks: unknown[] }[] }).pages[0]!.blocks[0];
  it('shows a label and its figure as one number, and leaves every other table as it is', () => {
    expect(blockOf('deck', [['Families on waiting list', '40']])).toEqual({ type: 'stat', value: '40', label: 'Families on waiting list' });
    expect(blockOf('deck', [['Beds', '12'], ['Tanks', '1']])).toMatchObject({ type: 'table' });
    expect(blockOf('deck', [['Rain tank', 'Funded']])).toMatchObject({ type: 'table' });
    expect(blockOf('report', [['Families on waiting list', '40']])).toMatchObject({ type: 'table' });
  });
});
