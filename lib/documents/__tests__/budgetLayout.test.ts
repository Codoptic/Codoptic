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
});
