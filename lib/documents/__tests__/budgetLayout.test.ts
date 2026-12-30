import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';

const budget: DocumentModel = { kind: 'sheet', title: 'Garden budget', theme: 'plain', sheets: [{
  name: 'Budget',
  title: 'Garden budget',
  columns: [{ header: 'Item' }, { header: 'Unit cost', format: 'currency' }],
  rows: [['Raised beds', 600], ['Water tank', 2400]],
  freezeHeader: true,
}] };

describe('budget workbook spacing', () => {
  it('gives the title its own height, centred, and indents body text away from the cell edges', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-layout-'));
    const r = await createDocument(budget, dir, 'budget-layout');
    expect(r.ok).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.worksheets[0]!;
    // The title row stands tall enough that its text does not touch the header row.
    expect(ws.getRow(1).height ?? 0).toBeGreaterThanOrEqual(30);
    expect(ws.getCell('A1').alignment?.vertical).toBe('middle');
    // Body text is indented from the cell edge.
    expect(ws.getCell('A3').alignment?.indent ?? 0).toBeGreaterThanOrEqual(1);
    expect(ws.getCell('B3').alignment?.indent ?? 0).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('prints a budget one page wide, repeats the header row, and gives a long title room for two lines', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-print-'));
    // Wide enough to print one page wide: a long item label and nine figure columns.
    const wideTitle = 'Garden budget for the full build with spend and overspend across every line';
    const wide = Array.from({ length: 9 }, (_, i) => ({ header: `Quarter ${i + 1}`, format: 'currency' as const }));
    const long: DocumentModel = { ...budget, title: wideTitle, sheets: [{ name: 'Budget', title: wideTitle, columns: [{ header: 'Item' }, ...wide], rows: [['A line item with a long description that runs on', ...wide.map(() => 100)]], freezeHeader: true }] };
    const r = await createDocument(long, dir, 'budget-print');
    expect(r.ok).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.worksheets[0]!;
    expect(ws.pageSetup.fitToPage).toBe(true);
    expect(ws.pageSetup.fitToWidth).toBe(1);
    expect(ws.pageSetup.fitToHeight).toBe(0);
    expect(ws.pageSetup.printTitlesRow).toBe('2:2');
    // A title of two lines needs about two rows of text, so the row is taller than a one-line title.
    expect(ws.getRow(1).height ?? 0).toBeGreaterThanOrEqual(60);
    expect(ws.getCell('A1').alignment?.wrapText).toBe(true);
  }, 120_000);
});
