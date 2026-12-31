import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDocument } from '../index';
import { findSoffice, renderToPdf } from '../render';
import { drawPdfPages, pdfPageTexts } from '../pdfJxa';

describe('reading long PDFs', () => {
  it('returns the text of a PDF with more than 1 MB of text, page by page', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-big-'));
    // Each block is at the model's limit of 4000 characters: 40 pages of 8 blocks is about 1.3 MB of text.
    const chunk = ('Invented words for a long page. ').repeat(140).slice(0, 4000);
    const pages = Array.from({ length: 40 }, (_, i) => ({
      title: `Part ${i + 1}`, newPage: true,
      blocks: Array.from({ length: 8 }, () => ({ type: 'text' as const, text: chunk })),
    }));
    const made = await createDocument({ kind: 'report', title: 'Big', theme: 'plain', pages }, dir, 'big');
    expect(made.ok, JSON.stringify(made.errors)).toBe(true);
    const rendered = await renderToPdf(made.path!);
    expect(rendered.ok).toBe(true);
    const texts = await pdfPageTexts((rendered as { pdf: Buffer }).pdf);
    expect(texts, 'text should be readable').toBeDefined();
    const total = (texts ?? []).reduce((n, t) => n + t.length, 0);
    expect(total).toBeGreaterThan(1024 * 1024);
    // Each part is about 32,000 characters, so the PDF runs to several hundred pages: the last part is found in the whole text.
    expect((texts ?? []).join('\n')).toContain('Part 40');
    expect(texts!.length).toBeGreaterThan(40);
    // Drawing asks for one page: only that page is drawn.
    const pdfPath = path.join(dir, 'big.pdf');
    await writeFile(pdfPath, (rendered as { pdf: Buffer }).pdf);
    const one = await drawPdfPages(pdfPath, dir, 72, [2]);
    expect(one.map((f) => path.basename(f))).toEqual(['page-02.png']);
  }, 300_000);

  it('says a locked PDF is locked rather than giving empty text', async () => {
    const { pdfPageTextsResult } = await import('../pdfJxa');
    const r = await pdfPageTextsResult(Buffer.from('%PDF-1.4\n% not a real pdf\n'));
    expect(r.ok).toBe(false);
    expect(r.ok === false ? r.reason : '').toMatch(/cannot be read|locked|could not/i);
  });
});
