import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMakeDocument, type PageLook } from '../tool';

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
});
