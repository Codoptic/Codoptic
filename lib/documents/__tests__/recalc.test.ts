import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createDocument } from '../index';
import { workOutFormulas, formulaSentence } from '../recalculate';
import { readDocumentFile } from '../read/index';
import { SOFFICE_CANDIDATES } from '../render';
import { makeFile, tempDir } from './fixtures';

vi.setConfig({ testTimeout: 180_000 });
const hasLibreOffice = SOFFICE_CANDIDATES.some((p) => existsSync(p));
const noLibreOffice = async () => undefined;

function sheetWith(rows: (string | number | { formula: string })[][]) {
  return {
    kind: 'sheet',
    title: 'Formula check',
    theme: 'plain',
    sheets: [{ name: 'Check', columns: [{ header: 'A' }, { header: 'B' }], rows }],
  };
}

describe('the formula sentence', () => {
  it('lists every error with its cell and formula', () => {
    const text = formulaSentence({ ok: true, count: 3, problems: [{ sheet: 'Budget', ref: 'D2', formula: '=1/0', problem: '#DIV/0!' }] });
    expect(text).toBe(' 3 formulas worked out. Fix these: Budget!D2 =1/0 gives #DIV/0!.');
  });

  it('says plainly when the formulas were not checked', () => {
    expect(formulaSentence({ ok: false, reason: 'LibreOffice is not installed' })).toMatch(/not checked: LibreOffice is not installed/);
  });
});

describe('without LibreOffice', () => {
  it('leaves the file as it was and says the values were not checked', async () => {
    const file = await makeFile('sheet', 'No engine book');
    const before = await readFile(file);
    const pass = await workOutFormulas(file, noLibreOffice);
    expect(pass.ok).toBe(false);
    if (!pass.ok) expect(pass.reason).toMatch(/LibreOffice is not installed/);
    expect((await readFile(file)).equals(before)).toBe(true);
  });
});

describe.skipIf(!hasLibreOffice)('with LibreOffice', () => {
  it('works out the values of a workbook the engine made, and stores them', async () => {
    const file = await makeFile('sheet', 'Stored values book');
    const pass = await workOutFormulas(file);
    expect(pass.ok).toBe(true);
    if (!pass.ok) return;
    expect(pass.count).toBe(4);
    expect(pass.problems).toEqual([]);
    const read = await readDocumentFile(file, { sheet: 'Budget', range: 'A2:C4' });
    expect(read.ok && read.text).toContain('C2=2400 [=B2*2]');
    expect(read.ok && read.text).toContain('B4=1500 [=SUM(B2:B3)]');
    expect(read.ok && read.text).not.toContain('no stored value yet');
  });

  it('reports a formula error with its cell and formula, from a workbook the engine made', async () => {
    const dir = await tempDir();
    const result = await createDocument(sheetWith([['ok', 1], ['divide', { formula: '1/0' }], ['missing', { formula: 'NOSUCHFUNCTION(1)' }]]), dir, 'Errors book');
    expect(result.ok).toBe(true);
    if (!result.ok || !result.path) return;
    const pass = await workOutFormulas(result.path);
    expect(pass.ok).toBe(true);
    if (!pass.ok) return;
    expect(pass.problems.map((p) => `${p.ref} ${p.formula} ${p.problem}`)).toEqual(
      expect.arrayContaining(['B3 =1/0 #DIV/0!']),
    );
    expect(pass.problems.some((p) => p.ref === 'B4' && /#NAME\?/.test(p.problem))).toBe(true);
    expect(formulaSentence(pass)).toMatch(/Fix these: Check!B3 =1\/0 gives #DIV\/0!/);
  });

  it('reports a circular reference and stores no fake value for it', async () => {
    const dir = await tempDir();
    const result = await createDocument(sheetWith([[{ formula: 'B2' }, { formula: 'A2' }]]), dir, 'Circular book');
    expect(result.ok).toBe(true);
    if (!result.ok || !result.path) return;
    const pass = await workOutFormulas(result.path);
    expect(pass.ok).toBe(true);
    if (!pass.ok) return;
    expect(pass.problems.length).toBeGreaterThan(0);
    expect(pass.problems[0]!.problem).toMatch(/circular|#|Err/i);
    const xml = (await readFile(result.path)).toString('latin1');
    expect(xml).not.toMatch(/Err:5/);
    expect((await readDocumentFile(result.path)).ok).toBe(true);
  });
});
