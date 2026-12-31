import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { createDocument } from '../index';
import { tableColumns } from '../layout';
import type { Block, DocumentModel, Page } from '../model';
import { fitPoster, FLYER_PAPER } from '../posterFit';
import { themeFor } from '../themes';
import { withFormulaFormats } from '../xlsx';

const plots: Extract<Block, { type: 'table' }> = { type: 'table', header: ['Plot type', 'Size', 'Fee', 'Available'], rows: [['Standard', '3 m × 3 m', '$40', '12'], ['Raised bed', '2 m × 1 m', '$30', '6'], ['Accessible', '1 m × 2 m', '$30', '4']] };

/** The narrowest a word may be set: about 0.6 of its type size for each letter. */
const wordIn = (word: string, size: number) => (word.length * size * 0.6) / 72;

describe('table columns', () => {
  it('gives each column at least its longest word, and uses the whole width', () => {
    const { widths, fits } = tableColumns(plots, 6, 16);
    expect(fits).toBe(true);
    expect(widths.reduce((n, v) => n + v, 0)).toBeCloseTo(6, 5);
    expect(widths[0]!).toBeGreaterThan(wordIn('Accessible', 16));
    expect(widths[3]!).toBeGreaterThan(wordIn('Available', 16));
    // The short column gives its room to the long ones.
    expect(widths[2]!).toBeLessThan(widths[0]!);
  });

  it('says when the longest words do not fit', () => {
    expect(tableColumns(plots, 2.4, 20).fits).toBe(false);
  });

  it('never sets a flyer table so narrow that a word breaks when another arrangement keeps it whole', () => {
    const page: Page = { title: 'Ellery Street Garden Open Day', blocks: [
      { type: 'text', text: 'Join us for a community open day. Tour plots, meet gardeners, sign up for your own plot.' },
      { type: 'table', header: ['Detail', 'Info'], rows: [['Date', 'Saturday 14 February 2027'], ['Time', '9:00 AM'], ['Location', 'Ellery Street Community Garden']] },
      { type: 'bullets', items: ['Guided tours', 'Seed swap', 'Composting demo', "Kids' planting corner", 'Morning tea provided'] },
      { type: 'heading', text: 'Plot Sign-Up' },
      plots,
      { type: 'text', text: 'Sign up at the table. First come, first served.' },
    ] };
    const fit = fitPoster(page, themeFor('field'), FLYER_PAPER);
    expect(fit.fits).toBe(true);
    for (const box of fit.boxes) {
      const block = box.block === undefined ? undefined : page.blocks[box.block];
      if (block?.type === 'table') expect(tableColumns(block, box.w, box.size).fits).toBe(true);
    }
  });
});

describe('totals in a budget', () => {
  const budget: DocumentModel = { kind: 'sheet', title: 'Garden budget', theme: 'plain', sheets: [{
    name: 'Budget',
    columns: [{ header: 'Item' }, { header: 'Quantity', format: 'number' }, { header: 'Unit cost', format: 'currency' }, { header: 'Total' }],
    rows: [['Raised beds', 12, 600, { formula: '=B2*C2' }], ['Water tank', 1, 2400, { formula: '=B3*C3' }], ['Total', '', '', { formula: '=SUM(D2:D3)' }]],
  }] };

  it('are shown as money when they come from a money column, right-aligned under their header', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-money-'));
    const r = await createDocument(budget, dir, 'budget-money');
    expect(r.ok).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.worksheets[0]!;
    for (const cell of ['D2', 'D3', 'D4']) {
      expect(ws.getCell(cell).numFmt).toContain('$');
      expect(ws.getCell(cell).alignment?.horizontal).toBe('right');
    }
  });

  it('stay plain numbers when no money is read, and a share of money is not shown as money', () => {
    const sheet = (formula: string, format?: 'currency' | 'number') => withFormulaFormats({ name: 'S', columns: [{ header: 'A', format }, { header: 'B' }], rows: [[1, { formula }]] }).columns[1]!.format;
    expect(sheet('=A2*2', 'number')).toBe('number');
    expect(sheet('=A2*2', 'currency')).toBe('currency');
    expect(sheet('=A2/A3', 'currency')).toBe('number');
    expect(withFormulaFormats({ name: 'S', columns: [{ header: 'A' }], rows: [['words'], [{ formula: '=1+1' }]] }).columns[0]!.format).toBeUndefined();
  });
});
