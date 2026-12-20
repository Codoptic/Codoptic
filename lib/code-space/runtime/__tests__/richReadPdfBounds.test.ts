import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { jsPDF } from 'jspdf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// READ-1 and READ-2 (QA pass 1): a page range bounds the work, and a read that ran out of time stops working.

const touched: number[] = [];
vi.mock('unpdf', async (importOriginal) => {
  const real = await importOriginal<typeof import('unpdf')>();
  return {
    ...real,
    getDocumentProxy: async (...args: Parameters<typeof real.getDocumentProxy>) => {
      const doc = await real.getDocumentProxy(...args);
      const getPage = doc.getPage.bind(doc);
      doc.getPage = (async (number: number) => {
        touched.push(number);
        // Slow enough that a stopped read is visible between two pages.
        await new Promise((resolve) => setTimeout(resolve, 15));
        return getPage(number);
      }) as typeof doc.getPage;
      return doc;
    },
  };
});

import { readPdf } from '../tools/richRead';

let root: string;
beforeEach(async () => {
  touched.length = 0;
  root = await mkdtemp(path.join(os.tmpdir(), 'pdf-bounds-'));
});
afterEach(async () => {
  delete process.env.CODE_SPACE_PDF_BUDGET_MS;
  await rm(root, { recursive: true, force: true });
});

function pdf(pages: number): Buffer {
  const doc = new jsPDF();
  for (let page = 1; page <= pages; page += 1) {
    if (page > 1) doc.addPage();
    doc.text(`text of page ${page}`, 10, 10);
  }
  return Buffer.from(doc.output('arraybuffer'));
}

describe('reading a PDF is bounded by what was asked for', () => {
  it('opens only the pages in the range', async () => {
    const file = path.join(root, 'book.pdf');
    await writeFile(file, pdf(40));
    const result = await readPdf(file, 'book.pdf', '5-6', false);
    expect(result.content).toContain('text of page 5');
    expect(result.content).toContain('text of page 6');
    expect(touched.sort((a, b) => a - b)).toEqual([5, 6]);
  });

  it('the default range opens at most the default pages, not the whole file', async () => {
    const file = path.join(root, 'book.pdf');
    await writeFile(file, pdf(40));
    await readPdf(file, 'book.pdf', undefined, false);
    expect(touched.length).toBeLessThanOrEqual(10);
  });

  it('a read that ran out of time stops opening pages', async () => {
    process.env.CODE_SPACE_PDF_BUDGET_MS = '40';
    const file = path.join(root, 'book.pdf');
    await writeFile(file, pdf(60));
    const result = await readPdf(file, 'book.pdf', '1-20', false);
    expect(result.content).toMatch(/took longer than/);
    const atReturn = touched.length;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(touched.length - atReturn).toBeLessThanOrEqual(1);
    expect(atReturn).toBeLessThan(20);
  });
});
