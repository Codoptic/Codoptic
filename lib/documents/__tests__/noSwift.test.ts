import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { pdfPageTexts } from '../contents';
import { PDF_PAGES_JXA, drawPdfPages } from '../pdfJxa';
import { findSoffice, renderToPdf } from '../render';
import { createDocument } from '../index';

const DIR = path.join(__dirname, '..');

describe('page reading and drawing do not need swift', () => {
  it('no page module calls the swift interpreter, which can open an install window', () => {
    for (const f of ['contents.ts', 'pagePictures.ts', 'pdfJxa.ts', 'index.ts']) {
      const src = readFileSync(path.join(DIR, f), 'utf8');
      expect(src, f).not.toMatch(/execFile\(\s*'swift'|'swift',/);
    }
  });

  it('the JavaScript-for-Automation script reads the PDFKit pages', () => {
    expect(PDF_PAGES_JXA).toContain('PDFDocument');
    expect(PDF_PAGES_JXA).toContain('thumbnailOfSizeForBox');
  });

  it('reads page texts and draws page pictures from a rendered PDF', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'jxa-'));
    const doc = { kind: 'report', title: 'Two pages', theme: 'plain', pages: [
      { title: 'First', blocks: [{ type: 'text', text: 'Alpha words.' }] },
      { title: 'Second', newPage: true, blocks: [{ type: 'text', text: 'Beta words.' }] },
    ] };
    const made = await createDocument(doc, dir, 'two');
    expect(made.ok).toBe(true);
    const rendered = await renderToPdf(made.path!);
    expect(rendered.ok).toBe(true);
    const pdf = path.join(dir, 'render.pdf');
    await writeFile(pdf, (rendered as { pdf: Buffer }).pdf);
    const texts = await pdfPageTexts((rendered as { pdf: Buffer }).pdf);
    expect(texts?.length).toBe(2);
    expect(texts?.[1]).toContain('Beta words.');
    const pics = await drawPdfPages(pdf, dir, 110);
    expect(pics.length).toBe(2);
  }, 120_000);
});
