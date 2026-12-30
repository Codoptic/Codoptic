import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createDocument } from '../index';
import { applyDocumentEdits } from '../edit';
import { shiftFormula } from '../edit/refs';
import { readDocumentFile } from '../read/index';
import { findSoffice } from '../render';
import { workOutFormulas } from '../recalculate';
import { tempDir } from './fixtures';

/** A budget with a title, a header, four items, a total and a chart of the costs. Formulas count from the header row, as the engine's model does. Invented figures. */
async function budgetFile(folder: string, name: string): Promise<string> {
  const line = (item: string, quantity: number, cost: number, row: number) => [item, quantity, cost, { formula: `B${row}*C${row}` }];
  const made = await createDocument({ kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{
    name: 'Budget', title: 'First-year budget (invented figures)', freezeHeader: true,
    columns: [{ header: 'Item' }, { header: 'Quantity', format: 'number' }, { header: 'Unit cost', format: 'currency' }, { header: 'Cost', format: 'currency' }],
    rows: [line('Raised bed', 12, 600, 2), line('Water tank', 1, 2400, 3), line('Hose and fittings', 4, 85, 4), line('Seed and seedlings', 1, 1500, 5), ['Total', '', '', { formula: 'SUM(D2:D5)' }]],
    chart: { kind: 'bar', title: 'Cost by item', labels: 0, values: [3] },
  }] }, folder, name);
  if (!made.ok || !made.path) throw new Error(`the budget was not made: ${made.errors?.join('; ')}`);
  return made.path;
}

describe('a formula reference moves when a row is inserted above it', () => {
  it('moves references at or below the row, grows a range that spans it, and leaves strings and functions alone', () => {
    expect(shiftFormula('SUM(D3:D6)', 'Budget', 'Budget', 4, 1)).toBe('SUM(D3:D7)');
    expect(shiftFormula('D4*2', 'Budget', 'Budget', 4, 1)).toBe('D5*2');
    expect(shiftFormula('D3', 'Budget', 'Budget', 4, 1)).toBe('D3');
    expect(shiftFormula('$D$4+B9', 'Budget', 'Budget', 4, 1)).toBe('$D$5+B10');
    expect(shiftFormula('Other!D5+Budget!D5', 'Budget', 'Budget', 4, 1)).toBe('Other!D5+Budget!D6');
    expect(shiftFormula("'Budget'!$A$3:$A$6", '', 'Budget', 4, 1)).toBe("'Budget'!$A$3:$A$7");
    expect(shiftFormula('A1:A10', 'Budget', 'Budget', 5, 1)).toBe('A1:A11');
    expect(shiftFormula('LOG10(D5)&"D5"', 'Budget', 'Budget', 4, 1)).toBe('LOG10(D6)&"D5"');
  });
});

describe('a row can be inserted in a workbook with formulas and a real Excel chart', () => {
  it('moves the formulas and the chart references, keeps the chart, and the totals are right after recalculation', async () => {
    if (!(await findSoffice())) return;
    const folder = await tempDir();
    const file = await budgetFile(folder, 'Budget');
    const out = await applyDocumentEdits(file, { ops: [{ op: 'insert_row', sheet: 'Budget', row: 4, values: ['Pump', 1, 900, '=B4*C4'] }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.changes.join(' ')).toContain('Inserted row 4 in Budget.');
    const text = await readDocumentFile(out.path, { sheet: 'Budget', range: 'A1:D9' });
    expect(text.ok && text.text).toContain('D8 [=SUM(D3:D7)]');
    expect(text.ok && text.text).toContain('D5 [=B5*C5]');

    const worked = await workOutFormulas(out.path);
    expect(worked.ok).toBe(true);
    const after = await readDocumentFile(out.path, { sheet: 'Budget', range: 'A8:D8' });
    expect(after.ok && after.text).toContain('D8=12340');

    const zip = await import('../office/zip');
    const opened = zip.readZip(await readFile(out.path), zip.ZIP_LIMITS);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const chart = opened.entries.get('xl/charts/chart1.xml')!.toString('utf8');
    expect(chart).toContain("<c:f>'Budget'!$A$3:$A$7</c:f>");
    expect(chart).toContain("<c:f>'Budget'!$D$3:$D$7</c:f>");
    expect(chart).toContain("<c:f>'Budget'!$D$2</c:f>");
    const drawing = opened.entries.get('xl/drawings/drawing1.xml')!.toString('utf8');
    const print = opened.entries.get('xl/workbook.xml')!.toString('utf8');
    // The print area covers the table and the chart under it (columns A to F), and grows by the inserted row.
    expect(print).toContain("'Budget'!$A1:$F25");
    // As in Excel: a corner of the chart at or below the new row (row 4, counted from 0 as 3) moves down one row, and one above it stays.
    const rowsOf = (xml: string) => [...xml.matchAll(/<xdr:row>(\d+)<\/xdr:row>/g)].map((m) => Number(m[1]));
    const source = zip.readZip(await readFile(file), zip.ZIP_LIMITS);
    if (!source.ok) throw new Error(source.reason);
    const was = rowsOf(source.entries.get('xl/drawings/drawing1.xml')!.toString('utf8'));
    expect(was).toHaveLength(2);
    expect(rowsOf(drawing)).toEqual(was.map((row) => (row >= 3 ? row + 1 : row)));
    expect(was.some((row) => row >= 3)).toBe(true);
  }, 180_000);

  it('a change to a cell leaves the chart and its drawing as they were', async () => {
    const folder = await tempDir();
    const file = await budgetFile(folder, 'Budget');
    const zip = await import('../office/zip');
    const before = zip.readZip(await readFile(file), zip.ZIP_LIMITS);
    const out = await applyDocumentEdits(file, { ops: [{ op: 'set_cell', sheet: 'Budget', ref: 'C4', value: 2600 }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok || !before.ok) return;
    const after = zip.readZip(await readFile(out.path), zip.ZIP_LIMITS);
    if (!after.ok) return;
    for (const name of ['xl/charts/chart1.xml', 'xl/drawings/drawing1.xml']) {
      expect(after.entries.get(name)!.equals(before.entries.get(name)!), name).toBe(true);
    }
    expect(after.entries.get('xl/charts/chart1.xml')!.toString('utf8')).toContain("<c:f>'Budget'!$D$3:$D$6</c:f>");
  }, 180_000);

  it('moves a named range with the row, so a print area grows with the table', async () => {
    const folder = await tempDir();
    const file = await budgetFile(folder, 'Named');
    const out = await applyDocumentEdits(file, { ops: [{ op: 'insert_row', sheet: 'Budget', row: 4, values: [] }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const zip = await import('../office/zip');
    const opened = zip.readZip(await readFile(out.path), zip.ZIP_LIMITS);
    if (!opened.ok) return;
    expect(opened.entries.get('xl/workbook.xml')!.toString('utf8')).toContain("'Budget'!$A1:$F25");
  }, 60_000);

  it('refuses an insert where a merged cell would be split, and says why', async () => {
    const folder = await tempDir();
    const file = await budgetFile(folder, 'Merged');
    const zip = await import('../office/zip');
    const { writeFile } = await import('node:fs/promises');
    const opened = zip.readZip(await readFile(file), zip.ZIP_LIMITS);
    if (!opened.ok) return;
    const sheet = opened.entries.get('xl/worksheets/sheet1.xml')!.toString('utf8').replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>');
    const map = new Map(opened.entries);
    map.set('xl/worksheets/sheet1.xml', Buffer.from(sheet));
    await writeFile(file, zip.writeZip(map));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'insert_row', sheet: 'Budget', row: 4, values: [] }], track: false });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.reason).toMatch(/merged cells, which would not move/);
  }, 60_000);
});
