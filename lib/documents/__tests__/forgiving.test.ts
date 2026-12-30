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
