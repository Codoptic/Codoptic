import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import ExcelJS from 'exceljs';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';

const budget: DocumentModel = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{
  name: 'Budget', title: 'First-year budget (invented)', freezeHeader: true,
  columns: [{ header: 'Item' }, { header: 'Quantity', format: 'number' }, { header: 'Cost', format: 'currency' }],
  rows: [['Raised bed', 12, 600], ['Water tank', 1, 2400], ['Seed', 1, 1500], ['Total', '', { formula: 'SUM(C3:C5)' }]],
  chart: { kind: 'bar', title: 'Cost by item', labels: 0, values: [2] },
}] };

describe('sheet chart: a real chart part in the workbook', () => {
  it('writes the chart, drawing and relationship parts, and points the chart at the sheet cells', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const r = await createDocument(budget, dir, 'budget-chart');
    expect(r.ok, JSON.stringify(r.errors)).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const names = zip.files.map((f) => f.path);
    expect(names).toContain('xl/charts/chart1.xml');
    expect(names).toContain('xl/drawings/drawing1.xml');
    expect(names).toContain('xl/drawings/_rels/drawing1.xml.rels');
    expect(names).toContain('xl/worksheets/_rels/sheet1.xml.rels');
    const chart = (await zip.files.find((f) => f.path === 'xl/charts/chart1.xml')!.buffer()).toString('utf8');
    expect(chart).toContain('<c:barChart>');
    // The header is on row 2 (the title is row 1), the items are rows 3 to 5, and the values are column C.
    expect(chart).toContain("'Budget'!$C$3:$C$5");
    expect(chart).toContain("'Budget'!$A$3:$A$5");
    expect(chart).toContain('Cost by item');
    const sheet = (await zip.files.find((f) => f.path === 'xl/worksheets/sheet1.xml')!.buffer()).toString('utf8');
    expect(sheet).toContain('<drawing ');
  });

  it('still opens as a workbook with its sheet data', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const r = await createDocument(budget, dir, 'budget-open');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    expect(wb.getWorksheet('Budget')!.getCell('A1').value).toBe('First-year budget (invented)');
  });
});
