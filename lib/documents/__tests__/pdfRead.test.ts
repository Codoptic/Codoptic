import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readDocumentFile } from '../read/index';
import { renderToPdf, findSoffice } from '../render';
import { createDocument } from '../index';
import { tempDir } from './fixtures';

describe('a PDF made by LibreOffice is read by page', () => {
  it('reads the words of each page, in order, with the page numbers', async () => {
    if (!(await findSoffice())) return;
    const folder = await tempDir();
    const made = await createDocument({
      kind: 'report',
      title: 'Garden plan',
      theme: 'plain',
      pages: [
        { title: 'First section', blocks: [{ type: 'text', text: 'Invented figures for the first section: forty beds.' }] },
        { title: 'Second section', blocks: [{ type: 'text', text: 'Invented notes for the second section: a water tank.' }] },
      ],
    }, folder, 'Garden plan');
    expect(made.ok).toBe(true);
    const rendered = await renderToPdf(made.path!);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    const pdf = path.join(folder, 'Garden plan from LibreOffice.pdf');
    await writeFile(pdf, rendered.pdf);
    const read = await readDocumentFile(pdf, {});
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.kind).toBe('pdf');
    expect(read.text).toMatch(/Page 1/);
    expect(read.text).toContain('forty beds');
    expect(read.text).toContain('a water tank');
    expect(read.text.indexOf('forty beds')).toBeLessThan(read.text.indexOf('a water tank'));
    expect(read.text).not.toMatch(/no text layer on this page/);
  }, 180_000);
});
