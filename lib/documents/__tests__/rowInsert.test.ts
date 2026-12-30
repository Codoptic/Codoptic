import { describe, expect, it } from 'vitest';
import { copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { applyDocumentEdits } from '../edit';
import { shiftFormula } from '../edit/refs';
import { readDocumentFile } from '../read/index';
import { findSoffice } from '../render';
import { workOutFormulas } from '../recalculate';
import { tempDir } from './fixtures';

const SAMPLE = '/Users/liamle/Downloads/codoptic-agent-bench/docs-samples/sample-budget.xlsx';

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
    const file = path.join(folder, 'Budget.xlsx');
    await copyFile(SAMPLE, file);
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
    expect(print).toContain("'Budget'!$A1:$D8");
    // The chart sat at rows 9 and 25 (counting from 1), below the insert at row 4, so it moves down one row with it.
    expect(drawing).toContain('<xdr:row>9</xdr:row>');
    expect(drawing).toContain('<xdr:row>25</xdr:row>');
  }, 180_000);

  it('a change to a cell leaves the chart and its drawing as they were', async () => {
    const folder = await tempDir();
    const file = path.join(folder, 'Budget.xlsx');
    await copyFile(SAMPLE, file);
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
    const file = path.join(folder, 'Named.xlsx');
    await copyFile(SAMPLE, file);
    const out = await applyDocumentEdits(file, { ops: [{ op: 'insert_row', sheet: 'Budget', row: 4, values: [] }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const zip = await import('../office/zip');
    const opened = zip.readZip(await readFile(out.path), zip.ZIP_LIMITS);
    if (!opened.ok) return;
    expect(opened.entries.get('xl/workbook.xml')!.toString('utf8')).toContain("'Budget'!$A1:$D8");
  }, 60_000);

  it('refuses an insert where a merged cell would be split, and says why', async () => {
    const folder = await tempDir();
    const file = path.join(folder, 'Merged.xlsx');
    await copyFile(SAMPLE, file);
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
