import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import { isRightToLeft, markWordXml } from '../rtl';

const arabicReport = { kind: 'report', title: 'خطة الحديقة المشتركة', theme: 'plain', pages: [
  { title: 'الملخص', blocks: [
    { type: 'text', text: 'ستخدم الحديقة نحو أربعين أسرة، ويأتي الماء من خزان.' },
    { type: 'bullets', items: ['أربعون أسرة على قائمة الانتظار', 'Grant closes 12 March'] },
    { type: 'table', header: ['البند', 'المبلغ'], rows: [['الأحواض', '7,200']] },
  ] },
] };

async function part(file: string, name: string): Promise<string> {
  const zip = await unzipper.Open.buffer(await readFile(file));
  return (await zip.files.find((f) => f.path === name)!.buffer()).toString('utf8');
}

describe('right to left', () => {
  it('detects Arabic and Hebrew text, and not English', () => {
    expect(isRightToLeft('خطة الحديقة المشتركة')).toBe(true);
    expect(isRightToLeft('שלום עולם')).toBe(true);
    expect(isRightToLeft('Garden plan')).toBe(false);
  });

  it('makes an Arabic report right to left: paragraphs and tables, not a left-to-right copy', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'rtl-'));
    const r = await createDocument(arabicReport, dir, 'arabic');
    expect(r.ok, JSON.stringify(r.errors)).toBe(true);
    const xml = await part(r.path!, 'word/document.xml');
    const paragraphs = xml.match(/<w:p[ >]/g)?.length ?? 0;
    const bidi = xml.match(/<w:bidi\/>/g)?.length ?? 0;
    expect(bidi).toBeGreaterThanOrEqual(paragraphs - 2);
    expect(xml).toContain('<w:bidiVisual/>');
    expect(await part(r.path!, 'word/footer1.xml').catch(() => '')).toMatch(/<w:bidi\/>/);
  });

  it('leaves an English report left to right', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'rtl-'));
    const r = await createDocument({ kind: 'report', title: 'Plan', theme: 'plain', pages: [{ title: 'Summary', blocks: [{ type: 'text', text: 'English words.' }] }] }, dir, 'english');
    const xml = await part(r.path!, 'word/document.xml');
    expect(xml).not.toContain('<w:bidi/>');
  });

  it('shows an Arabic workbook sheet right to left', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'rtl-'));
    const r = await createDocument({ kind: 'sheet', title: 'الميزانية', theme: 'plain', sheets: [{ name: 'الميزانية', columns: [{ header: 'البند' }, { header: 'المبلغ', format: 'currency' }], rows: [['الأحواض', 7200]] }] }, dir, 'arabic-sheet');
    expect(r.ok, JSON.stringify(r.errors)).toBe(true);
    const sheet = await part(r.path!, 'xl/worksheets/sheet1.xml');
    expect(sheet).toMatch(/<sheetView [^>]*rightToLeft="1"/);
  });

  it('turns a visual right or left alignment into start or end, so a right-to-left header stays on the right', () => {
    const cell = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr><w:jc w:val="right"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>';
    const out = markWordXml(cell);
    expect(out).toContain('<w:jc w:val="start"/>');
    expect(out).not.toMatch(/<w:jc w:val="right"\/>/);
    expect(out.indexOf('<w:bidi/>')).toBeLessThan(out.indexOf('<w:jc '));
    expect(markWordXml('<w:p><w:pPr><w:jc w:val="left"/></w:pPr></w:p>')).toContain('<w:jc w:val="end"/>');
    expect(markWordXml('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>')).toContain('<w:jc w:val="center"/>');
  });
});
