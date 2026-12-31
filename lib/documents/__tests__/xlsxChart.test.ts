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

describe('sheet look: chart clear of the table, axis in the column format, a print setup that fills the page', () => {
  it('puts the chart below the table, clear of the header band, starting at column A', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const r = await createDocument(budget, dir, 'budget-place');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const drawing = (await zip.files.find((f) => f.path === 'xl/drawings/drawing1.xml')!.buffer()).toString('utf8');
    const col = Number(/<xdr:from><xdr:col>(\d+)</.exec(drawing)?.[1]);
    const row = Number(/<xdr:from>[\s\S]*?<xdr:row>(\d+)</.exec(drawing)?.[1]);
    expect(col).toBe(0);
    // Title row 1, header row 2, three data rows and a total row: the chart starts after row 6 with a gap.
    expect(row).toBeGreaterThanOrEqual(7);
  });

  it('gives the value axis the number format of its column, not the raw number', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const r = await createDocument(budget, dir, 'budget-axis');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const chart = (await zip.files.find((f) => f.path === 'xl/charts/chart1.xml')!.buffer()).toString('utf8');
    expect(chart).toMatch(/<c:valAx>[\s\S]*?<c:numFmt formatCode="&quot;\$&quot;#,##0" sourceLinked="0"\/>/);
  });

  it('prints a narrow sheet in portrait at a scale that fills the width, and a wide sheet landscape fitted to width', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const narrow: DocumentModel = { kind: 'sheet', title: 'Narrow', theme: 'plain', sheets: [{ name: 'Only', title: 'Only (invented)', columns: [{ header: 'Item' }, { header: 'Amount', format: 'currency' }], rows: [['Seed', 12], ['Total', { formula: 'SUM(B3:B3)' }]] }] };
    const wide: DocumentModel = { kind: 'sheet', title: 'Wide', theme: 'plain', sheets: [{ name: 'Wide', title: 'Wide (invented)', columns: Array.from({ length: 9 }, (_, i) => ({ header: `Column heading number ${i + 1}`, format: 'currency' as const })), rows: [Array.from({ length: 9 }, () => 1000)] }] };
    const n = await createDocument(narrow, dir, 'narrow');
    const w = await createDocument(wide, dir, 'wide');
    const sheetXml = async (p: string) => (await (await unzipper.Open.buffer(await readFile(p))).files.find((f) => f.path === 'xl/worksheets/sheet1.xml')!.buffer()).toString('utf8');
    const ns = await sheetXml(n.path!);
    const ws = await sheetXml(w.path!);
    expect(ns).toMatch(/orientation="portrait"/);
    expect(ns).toMatch(/scale="\d+"/);
    expect(ws).toMatch(/orientation="landscape"/);
    expect(ws).toMatch(/fitToWidth="1"/);
  });

  it('prints the chart with its table: the print area reaches the chart bottom and right edge', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'xchart-'));
    const r = await createDocument(budget, dir, 'budget-print');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const drawing = (await zip.files.find((f) => f.path === 'xl/drawings/drawing1.xml')!.buffer()).toString('utf8');
    const to = /<xdr:to><xdr:col>(\d+)<\/xdr:col>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/.exec(drawing);
    const workbook = (await zip.files.find((f) => f.path === 'xl/workbook.xml')!.buffer()).toString('utf8');
    const area = /Print_Area[^>]*>[^<]*!\$A\$?1:\$([A-Z]+)\$?(\d+)</.exec(workbook);
    expect(to && area).toBeTruthy();
    const colNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
    expect(Number(area![2])).toBeGreaterThanOrEqual(Number(to![2]));
    expect(colNumber(area![1]!)).toBeGreaterThanOrEqual(Number(to![1]));
  });
});
