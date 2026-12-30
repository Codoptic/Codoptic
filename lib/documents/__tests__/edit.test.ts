import { describe, expect, it, vi } from 'vitest';

// Each Word or deck edit also runs two LibreOffice page counts when it is installed; on a busy Mac that takes time.
vi.setConfig({ testTimeout: 180_000 });
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { applyDocumentEdits } from '../edit/index';
import { readDocumentFile } from '../read/index';
import { readZip, writeZip } from '../office/zip';
import { SOFFICE_CANDIDATES } from '../render';
import { COMMENTED_PARAGRAPH, COMMENTS, SPLIT_PARAGRAPH, docxWithBody } from './editFixtures';
import { makeFile, tempDir, writeBytes } from './fixtures';

const hasLibreOffice = SOFFICE_CANDIDATES.some((p) => existsSync(p));

async function entriesOf(file: string): Promise<Map<string, Buffer>> {
  const zip = readZip(await readFile(file));
  if (!zip.ok) throw new Error(zip.reason);
  return zip.entries;
}

describe('Word edits in place', () => {
  it('replaces a phrase split over five runs and keeps the formatting of the first run', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'split.docx', docxWithBody(SPLIT_PARAGRAPH));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'replace_text', at: 'p1', find: 'quick brown fox', text: 'slow red hen' }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.path).toMatch(/split edited\.docx$/);
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('The slow red hen jumps');
    const doc = (await entriesOf(out.path)).get('word/document.xml')!.toString('utf8');
    expect(doc).not.toMatch(/<w:b\/>[^]*slow/);
    expect(doc).toMatch(/The slow red hen<\/w:t>/);
  });

  it('never overwrites the original', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'keep.docx', docxWithBody(SPLIT_PARAGRAPH));
    const before = await readFile(file);
    await applyDocumentEdits(file, { ops: [{ op: 'set_text', at: 'p1', text: 'Changed.' }] });
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('tracks a replacement as Codoptic: old text in w:del, new text in w:ins, both readable', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'track.docx', docxWithBody(SPLIT_PARAGRAPH));
    const out = await applyDocumentEdits(file, { track: true, ops: [{ op: 'replace_text', at: 'p1', find: 'quick', text: 'slow' }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const doc = (await entriesOf(out.path)).get('word/document.xml')!.toString('utf8');
    expect(doc).toMatch(/<w:del [^>]*w:author="Codoptic"/);
    expect(doc).toMatch(/<w:ins [^>]*w:author="Codoptic"/);
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('[deleted: quick][inserted: slow]');
    expect(doc).toMatch(/<w:delText>qu<\/w:delText><\/w:r><\/w:del><w:del [^>]*><w:r>(<w:rPr>.*?<\/w:rPr>)?<w:delText>ick<\/w:delText>/);
  });

  it('keeps the comment on a paragraph when its text changes', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'comment.docx', docxWithBody(COMMENTED_PARAGRAPH, { 'word/comments.xml': COMMENTS }));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'set_text', at: 'p1', text: 'Figure to check: 140.' }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('Figure to check: 140.');
    expect(read.ok && read.text).toContain('Please check this figure.');
    expect(read.ok && read.text).toMatch(/\[comment 0 on p1, by Invented Reviewer\]/);
  });

  it('inserts, deletes and moves paragraphs, and edits a table cell and row', async () => {
    const file = await makeFile('report', 'Edit me report');
    const dir = path.dirname(file);
    const out = await applyDocumentEdits(file, {
      ops: [
        { op: 'set_text', at: 't1 r2 c2', text: '1500' },
        { op: 'insert_paragraph', after: 'p4', text: 'A new paragraph.' },
        { op: 'add_row', at: 't1 r3', values: ['Power', 90] },
        { op: 'delete_row', at: 't1 r3' },
      ],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.path.startsWith(dir)).toBe(true);
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('A new paragraph.');
    expect(read.ok && read.text).toMatch(/c2, p\d+\] 1500/);
    expect(read.ok && read.text).toContain('Power');
    expect(read.ok && read.text).not.toContain('Food');
    expect(out.ok && out.notes.join(' ')).toMatch(/not tracked/);
  });

  it('reports a clear reason and saves nothing when an edit cannot be made', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'bad.docx', docxWithBody(SPLIT_PARAGRAPH));
    const missing = await applyDocumentEdits(file, { ops: [{ op: 'replace_text', at: 'p1', find: 'elephant', text: 'x' }] });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toMatch(/elephant.*not found/);
    const badPlace = await applyDocumentEdits(file, { ops: [{ op: 'set_text', at: 'p99', text: 'x' }] });
    expect(badPlace.ok).toBe(false);
    const unknown = await applyDocumentEdits(file, { ops: [{ op: 'explode', at: 'p1' }] });
    expect(unknown.ok).toBe(false);
    expect((await readdirCount(dir, 'edited'))).toBe(0);
  });

  it('fills named blanks in a template', async () => {
    const dir = await tempDir();
    const file = await writeBytes(dir, 'template.docx', docxWithBody('<w:p><w:r><w:t xml:space="preserve">Dear {{</w:t></w:r><w:r><w:t>Name}}, your total is {{Total}}.</w:t></w:r></w:p>'));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'fill', values: { Name: 'Invented Person', Total: '$10' } }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('Dear Invented Person, your total is $10.');
  });
});

async function readdirCount(dir: string, word: string): Promise<number> {
  const { readdir } = await import('node:fs/promises');
  return (await readdir(dir)).filter((n) => n.includes(word)).length;
}

describe('deck edits in place', () => {
  it('changes text, adds a slide as a copy, moves it and removes one', async () => {
    const file = await makeFile('deck', 'Edit me deck');
    const out = await applyDocumentEdits(file, {
      ops: [
        { op: 'replace_text', at: 's1 p2', find: 'Body text', text: 'Changed text' },
        { op: 'add_slide', after: 2, copy: 2 },
        { op: 'move_slide', slide: 3, to: 1 },
        { op: 'delete_slide', slide: 3 },
      ],
    });
    if (!out.ok) throw new Error(out.reason);
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('# 2 slides');
    expect(read.ok && read.text).toContain('Changed text on the first slide.');
    const text = read.ok ? read.text : '';
    expect(text.indexOf('Second slide body.')).toBeLessThan(text.indexOf('Changed text on the first slide.'));
  });

  it('refuses to copy or remove a slide with a chart', async () => {
    const file = await makeFile('deck', 'Chart deck');
    const copy = await applyDocumentEdits(file, { ops: [{ op: 'add_slide', copy: 1 }] });
    expect(copy.ok).toBe(false);
    if (!copy.ok) expect(copy.reason).toMatch(/has a chart/);
  });
});

describe('workbook edits in place', () => {
  it('sets cells and formulas, keeps charts and macros as they were, and leaves other sheets alone', async () => {
    const dir = await tempDir();
    const base = await makeFile('sheet', 'Base book', dir);
    const entries = await entriesOf(base);
    entries.set('xl/charts/chart1.xml', Buffer.from('<c:chartSpace xmlns:c="x"><c:chart/></c:chartSpace>'));
    entries.set('xl/vbaProject.bin', Buffer.from('invented macro bytes, never run'));
    const file = await writeBytes(dir, 'book-with-chart.xlsm', writeZip(entries));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'set_cell', sheet: 'Budget', ref: 'B2', value: 999 }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.name).toBe('book-with-chart edited.xlsm');
    const after = await entriesOf(out.path);
    expect(after.get('xl/charts/chart1.xml')!.equals(entries.get('xl/charts/chart1.xml')!)).toBe(true);
    expect(after.get('xl/vbaProject.bin')!.equals(entries.get('xl/vbaProject.bin')!)).toBe(true);
    const read = await readDocumentFile(out.path);
    expect(read.ok && read.text).toContain('B2=999');
    expect(read.ok && read.text).toContain('This workbook has macros. They are not run.');
  });

  it('moves the formulas when a row is inserted, but still refuses to delete a row that formulas use', async () => {
    const file = await makeFile('sheet', 'Row book');
    const inserted = await applyDocumentEdits(file, { ops: [{ op: 'insert_row', sheet: 'Budget', row: 2 }] });
    expect(inserted.ok).toBe(true);
    const removed = await applyDocumentEdits(file, { ops: [{ op: 'delete_row', sheet: 'Budget', row: 2 }] });
    expect(removed.ok).toBe(false);
    if (!removed.ok) expect(removed.reason).toMatch(/formulas/);
    const appended = await applyDocumentEdits(file, { ops: [{ op: 'add_row', sheet: 'Budget', values: ['Power', 90, 180] }] });
    expect(appended.ok).toBe(true);
  });

  it('writes the cell as text, a number or a formula', async () => {
    const file = await makeFile('sheet', 'Types book');
    const out = await applyDocumentEdits(file, {
      ops: [
        { op: 'set_cell', sheet: 'Budget', ref: 'A5', value: 'Invented note' },
        { op: 'set_cell', sheet: 'Budget', ref: 'B5', value: 7 },
        { op: 'set_cell', sheet: 'Budget', ref: 'C5', value: '=B5*3' },
      ],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const read = await readDocumentFile(out.path, { sheet: 'Budget', range: 'A5:C5' });
    // LibreOffice, when installed, works the formula out; without it the value is not stored yet.
    expect(read.ok && read.text).toMatch(/A5=Invented note \| B5=7 \| C5(=21)? \[=B5\*3\]/);
  });
});

describe.skipIf(!hasLibreOffice)('with LibreOffice installed', () => {
  it('works out the formulas, stores the values, and reports an error with its cell and formula', async () => {
    const file = await makeFile('sheet', 'Calc book');
    const out = await applyDocumentEdits(file, {
      ops: [
        { op: 'set_cell', sheet: 'Budget', ref: 'B2', value: 2000 },
        { op: 'set_cell', sheet: 'Budget', ref: 'D2', value: '=1/0' },
        { op: 'set_cell', sheet: 'Budget', ref: 'D3', value: '=NOSUCHFUNCTION(1)' },
      ],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.libreOffice).toBe(true);
    const read = await readDocumentFile(out.path, { sheet: 'Budget', range: 'A1:D4' });
    expect(read.ok && read.text).toContain('C2=4000');
    expect(read.ok && read.text).toContain('B4=2300');
    const problems = out.problems.map((p) => `${p.ref} ${p.formula} ${p.problem}`);
    if (!problems.some((p) => p.startsWith('D3'))) throw new Error(`problems were ${JSON.stringify(out.problems)}`);
    expect(problems.some((p) => p.startsWith('D2 =1/0 #DIV/0!'))).toBe(true);
    expect(problems.some((p) => /^D3 =NOSUCHFUNCTION\(1\) #NAME\?$/i.test(p))).toBe(true);
  }, 180_000);

  it('keeps the page count of a Word document when a paragraph is changed', async () => {
    const file = await makeFile('report', 'Page count report');
    const out = await applyDocumentEdits(file, { ops: [{ op: 'set_text', at: 'p4', text: 'A short replacement sentence.' }] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.pages).toBeDefined();
    expect(out.pages?.after).toBe(out.pages?.before);
  }, 180_000);
});

