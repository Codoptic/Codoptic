import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { recipeToDocument } from '../recipes';
import { createDocument } from '../index';

/** Invented budget: the second item has no cost yet, so its cell is for the person to fill in. */
const budget = {
  recipe: 'budget',
  title: 'Garden budget (invented figures)',
  columns: [
    { header: 'Item', type: 'text' },
    { header: 'Quantity', type: 'number' },
    { header: 'Cost', type: 'money', total: true },
  ],
  rows: [
    ['Raised bed', 2, 600],
    ['Water tank', 1, ''],
  ],
};

async function sheetParts(file: string) {
  const zip = await unzipper.Open.buffer(await readFile(file));
  const text = async (name: string) => (await zip.files.find((f) => f.path === name)?.buffer())?.toString('utf8') ?? '';
  return { sheet: await text('xl/worksheets/sheet1.xml'), styles: await text('xl/styles.xml'), strings: await text('xl/sharedStrings.xml') };
}

describe('budget shading and note', () => {
  it('shades only the cells the person fills in, and says so on the sheet in one line', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-tint-'));
    const doc = recipeToDocument(budget);
    if (!doc.ok) throw new Error(doc.errors.join('; '));
    const r = await createDocument(doc.document, dir, 'budget-tint');
    expect(r.ok).toBe(true);
    const { sheet, strings } = await sheetParts(r.path!);
    // Row 1 is the title and row 2 the header, so the items are rows 3 and 4. Typed figures keep the plain style;
    // the empty cost cell (C4) takes the shading.
    const cellXml = (ref: string) => new RegExp(`<c r="${ref}"[^>]*>`).exec(sheet)?.[0] ?? '';
    const style = (ref: string) => /s="(\d+)"/.exec(cellXml(ref))?.[1];
    expect(style('B3')).toBe(style('B4'));
    expect(style('C4')).not.toBe(style('C3'));
    expect(strings).toContain('Shaded cells are for you to fill in.');
  }, 120_000);

  it('leaves out the note and the shading when every figure is given', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'budget-full-'));
    const full = { ...budget, rows: [['Raised bed', 2, 600], ['Water tank', 1, 2400]] };
    const doc = recipeToDocument(full);
    if (!doc.ok) throw new Error(doc.errors.join('; '));
    const r = await createDocument(doc.document, dir, 'budget-full');
    expect(r.ok).toBe(true);
    const { strings } = await sheetParts(r.path!);
    expect(strings).not.toContain('Shaded cells are for you to fill in.');
  }, 120_000);
});
