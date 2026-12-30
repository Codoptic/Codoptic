import { describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseCsv, csvToSheetModel, markdownToReportModel, officeToPdf } from '../convert';
import { convertAction } from '../fileActions';
import { readDocumentFile } from '../read/index';
import { findSoffice } from '../render';
import { makeFile, tempDir } from './fixtures';

const MARKDOWN = `# Quarterly plan

Invented notes for the quarter.
Second line of the same paragraph.

- First goal
- Second goal

| Item | Cost |
| --- | --- |
| Desk | 120 |
| Chair | 80 |
`;

describe('CSV and Markdown parsing', () => {
  it('reads quoted cells, doubled quotes, commas and CRLF line ends', () => {
    expect(parseCsv('a,"b, c","say ""hi""",d\r\n1,2,3,4\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"', 'd'],
      ['1', '2', '3', '4'],
    ]);
  });

  it('keeps numeric columns as numbers and leaves text columns as text', () => {
    const out = csvToSheetModel('Item,Cost,Note\nDesk,120,fine\nChair,80.5,\n', 'Budget');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rows = out.model.kind === 'sheet' ? (out.model.sheets?.[0]?.rows ?? []) : [];
    expect(rows[0]).toEqual(['Desk', 120, 'fine']);
    expect(rows[1]).toEqual(['Chair', 80.5, '']);
  });

  it('refuses an empty CSV', () => {
    expect(csvToSheetModel('', 'Empty').ok).toBe(false);
  });

  it('turns Markdown headings, paragraphs, bullets and tables into report blocks', () => {
    const model = markdownToReportModel(MARKDOWN, 'fallback');
    expect(model.kind).toBe('report');
    const blocks = model.kind === 'report' ? (model.pages?.[0]?.blocks ?? []) : [];
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'text', 'bullets', 'table']);
    const table = blocks[3];
    expect(table?.type === 'table' && table.rows).toEqual([['Desk', '120'], ['Chair', '80']]);
  });
});

describe('convert action', () => {
  it('makes a Word report from Markdown and a workbook from CSV, leaving the sources as they were', async () => {
    const folder = await tempDir();
    const md = path.join(folder, 'Plan.md');
    await writeFile(md, MARKDOWN);
    const csv = path.join(folder, 'Budget.csv');
    await writeFile(csv, 'Item,Cost\nDesk,120\n');
    const word = await convertAction({ path: 'Plan.md' }, folder);
    expect(word.failed).toBeFalsy();
    expect(word.files?.[0]?.name).toBe('Plan.docx');
    const read = await readDocumentFile(path.join(folder, 'Plan.docx'), {});
    expect(read.ok && read.text).toContain('First goal');
    const sheet = await convertAction({ path: 'Budget.csv' }, folder);
    expect(sheet.files?.[0]?.name).toBe('Budget.xlsx');
    expect(await readFile(md, 'utf8')).toBe(MARKDOWN);
  });

  it('refuses a file type it cannot convert', async () => {
    const folder = await tempDir();
    await writeFile(path.join(folder, 'notes.txt'), 'hello');
    const out = await convertAction({ path: 'notes.txt' }, folder);
    expect(out.failed).toBe(true);
  });

  it('says plainly that PDF needs LibreOffice when it is not installed', async () => {
    const folder = await tempDir();
    const file = await makeFile('report', 'Brief', folder);
    const out = await officeToPdf(file, folder, async () => undefined);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.reason).toMatch(/LibreOffice is not installed/);
  });
});

describe('Office to PDF with LibreOffice', () => {
  it('makes a PDF beside the original and reports its pages', async () => {
    if (!(await findSoffice())) return;
    const folder = await tempDir();
    const file = await makeFile('report', 'Brief to PDF', folder);
    const before = await readFile(file);
    const out = await officeToPdf(file, folder);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.name).toBe('Brief to PDF.pdf');
    expect((await readFile(out.path)).subarray(0, 4).toString()).toBe('%PDF');
    expect(out.pages).toBeGreaterThan(0);
    expect((await readFile(file)).equals(before)).toBe(true);
  }, 180_000);
});
