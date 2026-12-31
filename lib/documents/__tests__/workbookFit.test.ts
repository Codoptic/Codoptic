import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import ExcelJS from 'exceljs';
import { recipeToDocument } from '../recipes';
import { createDocument } from '../index';
import { workOutFormulas } from '../recalculate';
import { SOFFICE_CANDIDATES } from '../render';

const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));  // LibreOffice is missing on Linux: these run on the Mac only.
import type { DocumentModel } from '../model';

async function xmlParts(file: string) {
  const zip = await unzipper.Open.buffer(await readFile(file));
  const text = async (name: string) => (await zip.files.find((f) => f.path === name)?.buffer())?.toString('utf8') ?? '';
  return { sheet: await text('xl/worksheets/sheet1.xml'), styles: await text('xl/styles.xml'), workbook: await text('xl/workbook.xml') };
}

/** The width of a 1-based column, read from the sheet's <cols> element. */
function widthOf(sheet: string, column: number): number {
  const col = [...sheet.matchAll(/<col [^>]*\/>/g)].map((m) => m[0]).find((c) => {
    const min = Number(/min="(\d+)"/.exec(c)?.[1]);
    const max = Number(/max="(\d+)"/.exec(c)?.[1]);
    return min <= column && column <= max;
  });
  return Number(/width="([\d.]+)"/.exec(col ?? '')?.[1] ?? 0);
}

async function writeSheet(doc: DocumentModel, name: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), `${name}-`));
  const r = await createDocument(doc, dir, name);
  expect(r.ok).toBe(true);
  return xmlParts(r.path!);
}

describe('workbook column widths and wrapping', () => {
  it('sizes a money column to the amount as it is printed, so it never shows ###', async () => {
    // "$1,234,567.50" is 13 characters as printed; the column must hold it with room to spare.
    const { sheet } = await writeSheet({
      kind: 'sheet', title: 'Money', theme: 'plain',
      sheets: [{ name: 'Money', columns: [{ header: 'Item', format: 'text' }, { header: 'Amount', format: 'currency' }], rows: [['Land', 1234567.5]] }],
    }, 'width-money');
    expect(widthOf(sheet, 2)).toBeGreaterThanOrEqual(13 * 1.15 + 2);
  }, 120_000);

  it('wraps a long item name onto a taller row instead of cutting it', async () => {
    const long = 'Supply and install twelve raised garden beds with timber edging and fitted drip irrigation';
    const dir = await mkdtemp(path.join(os.tmpdir(), 'wrap-item-'));
    const r = await createDocument({
      kind: 'sheet', title: 'Items', theme: 'plain',
      sheets: [{ name: 'Items', title: 'Items', columns: [{ header: 'Item', format: 'text' }, { header: 'Cost', format: 'currency' }], rows: [[long, 600]] }],
    }, dir, 'wrap-item');
    expect(r.ok).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.worksheets[0]!;
    // The long name is on row 3 (title, header, then the first item). Its row must be taller than one line, and it wraps.
    expect(ws.getRow(3).height ?? 0).toBeGreaterThan(20);
    expect(ws.getCell('A3').alignment?.wrapText).toBe(true);
  }, 120_000);
});

describe('workbook printing', () => {
  it('prints every sheet one page wide, with the header row repeated', async () => {
    const { sheet, workbook } = await writeSheet({
      kind: 'sheet', title: 'Wide', theme: 'plain',
      sheets: [{ name: 'Wide', columns: Array.from({ length: 9 }, (_, i) => ({ header: `Column ${i + 1}`, format: 'currency' as const })), rows: [Array.from({ length: 9 }, (_, i) => 1000 * (i + 1))] }],
    }, 'print-wide');
    expect(sheet).toMatch(/<pageSetUpPr fitToPage="1"\/>/);
    expect(sheet).toMatch(/fitToWidth="1"/);
    expect(sheet).toMatch(/fitToHeight="0"/);
    expect(workbook).toMatch(/_xlnm\.Print_Titles/);
  }, 120_000);

  it('fits a narrow sheet one page wide too, so no column can go to a page of its own', async () => {
    const { sheet } = await writeSheet({
      kind: 'sheet', title: 'Narrow', theme: 'plain',
      sheets: [{ name: 'Narrow', columns: [{ header: 'Item', format: 'text' }, { header: 'Cost', format: 'currency' }], rows: [['Bed', 600]] }],
    }, 'print-narrow');
    expect(sheet).toMatch(/<pageSetUpPr fitToPage="1"\/>/);
    expect(sheet).toMatch(/fitToWidth="1"/);
  }, 120_000);
});

describe('budget remaining', () => {
  /** Invented budget: Remaining is Budget less Spent on every row, and an empty Spent counts as nothing spent. */
  const spendBudget = {
    recipe: 'budget',
    title: 'Garden budget (invented)',
    columns: [
      { header: 'Item', type: 'text' },
      { header: 'Budget', type: 'money', total: true },
      { header: 'Spent', type: 'money', total: true },
      { header: 'Remaining', type: 'money', total: true },
    ],
    rows: [['Raised bed', 600, 400, { formula: 'B2-C2' }], ['Water tank', 2400, '', { formula: 'B3-C3' }]],
  };

  it('writes Remaining as Budget less Spent on each row, with the total row adding all three columns', () => {
    const r = recipeToDocument(spendBudget);
    if (!r.ok) throw new Error(r.errors.join('; '));
    const rows = r.document.sheets?.[0]?.rows ?? [];
    expect(rows[0]?.[3]).toEqual({ formula: 'B2-C2' });
    expect(rows[1]?.[3]).toEqual({ formula: 'B3-C3' });
    expect(rows[2]).toEqual(['Total', { formula: 'SUM(B2:B3)' }, { formula: 'SUM(C2:C3)' }, { formula: 'SUM(D2:D3)' }]);
  });

  it.skipIf(!HAS_SOFFICE)('after LibreOffice recalculates, the three totals agree: Budget less Spent is Remaining', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-agree-'));
    const r = recipeToDocument(spendBudget);
    if (!r.ok) throw new Error(r.errors.join('; '));
    const made = await createDocument(r.document, dir, 'budget-agree');
    expect(made.ok).toBe(true);
    const pass = await workOutFormulas(made.path!);
    expect(pass.ok).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(made.path!);
    const ws = wb.worksheets[0]!;
    const total = (col: string) => Number((ws.getCell(`${col}5`).result ?? ws.getCell(`${col}5`).value) as number);
    // Totals are on row 5 (title, header, two items). Budget 3,000 less Spent 400 is 2,600, and the three totals agree.
    expect(total('B')).toBe(3000);
    expect(total('C')).toBe(400);
    expect(total('D')).toBe(total('B') - total('C'));
    // Row 3 is the raised bed (600 less 400); row 4 is the water tank, with nothing spent yet.
    expect(Number(ws.getCell('D3').result)).toBe(200);
    expect(Number(ws.getCell('D4').result)).toBe(2400);
  }, 120_000);

  it('shows an overspend as a negative amount in red, so the sign is there without colour alone', async () => {
    const { styles } = await writeSheet({
      kind: 'sheet', title: 'Over', theme: 'plain',
      sheets: [{ name: 'Over', columns: [{ header: 'Remaining', format: 'currency' }], rows: [[-125]] }],
    }, 'overspend');
    // The styles file writes the quotes as &quot;, so they are decoded before the format is compared.
    expect(styles.replace(/&quot;/g, '"')).toContain('[Red]-"$"#,##0.00');
  }, 120_000);
});
