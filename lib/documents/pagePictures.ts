/**
 * One picture per page of a document, so the agent can look at what was drawn. Uses LibreOffice to make a PDF when it
 * is installed, then macOS PDFKit (through osascript, which every Mac has) to draw each page. Without
 * LibreOffice it falls back to the Quick Look thumbnail, which is page one only, and says so.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findSoffice, renderToPdf } from './render';
import { drawPdfPages } from './pdfJxa';

const run = promisify(execFile);

export interface PagePictures {
  ok: boolean;
  /** Paths of the PNG pictures, in page order. */
  pictures: string[];
  /** Set when the pictures do not cover every page, or the look could not be drawn. Says what is missing. */
  partial?: string;
}

/**
 * How many pages could be drawn, when the file's own page count is known. A count of 0 means no count is known (a
 * workbook has no page list in the model), so nothing is reported for it. Flowing sections mean the model's page
 * count is not the file's page count, so callers pass the PDF's count, never the model's.
 */
export function pageCoverage(expectedPages: number, drawn: number): string | undefined {
  if (expectedPages <= 0 || drawn === expectedPages) return undefined;
  return `${drawn} of ${expectedPages} pages could be drawn`;
}

async function quickLook(file: string, outDir: string): Promise<string | undefined> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'ql-'));
  try {
    await run('qlmanage', ['-t', '-s', '1000', '-o', work, file], { timeout: 60_000 });
    const png = path.join(work, `${path.basename(file)}.png`);
    const data = await readFile(png);
    await writeFile(path.join(outDir, 'page-01.png'), data);
    return undefined;
  } catch {
    return 'Quick Look could not draw the first page';
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Draws the pages of one file into `outDir` as page-01.png, page-02.png and so on. `only` (pages counting from 1) draws just
 * those pages. A PDF is drawn as it is, without a LibreOffice render first, so a long scan costs only the pages asked for.
 */
export async function drawPages(file: string, outDir: string, expectedPages = 0, dpi = 110, only?: number[]): Promise<PagePictures> {
  await mkdir(outDir, { recursive: true });
  const isPdf = (await readFile(file).then((b) => b.subarray(0, 5).toString('latin1')).catch(() => '')) === '%PDF-';
  if (isPdf) {
    try {
      const pictures = await drawPdfPages(file, outDir, dpi, only);
      return { ok: true, pictures, partial: only ? undefined : pageCoverage(expectedPages, pictures.length) };
    } catch (error) {
      return { ok: false, pictures: [], partial: `The pages could not be drawn: ${error instanceof Error ? error.message.slice(0, 200) : 'PDFKit failed'}` };
    }
  }
  if (!(await findSoffice())) {
    const err = await quickLook(file, outDir);
    if (err) return { ok: false, pictures: [], partial: err };
    return { ok: true, pictures: [path.join(outDir, 'page-01.png')], partial: `LibreOffice is not installed: only page 1 was drawn (Quick Look). ${pageCoverage(expectedPages, 1) ?? ''}`.trim() };
  }
  const rendered = await renderToPdf(file);
  if (!rendered.ok) return { ok: false, pictures: [], partial: rendered.reason };
  const pdfPath = path.join(outDir, 'render.pdf');
  await writeFile(pdfPath, rendered.pdf);
  let pictures: string[];
  try {
    pictures = await drawPdfPages(pdfPath, outDir, dpi, only);
  } catch (error) {
    return { ok: false, pictures: [], partial: `The pages could not be drawn: ${error instanceof Error ? error.message.slice(0, 200) : 'PDFKit failed'}` };
  }
  return { ok: true, pictures, partial: only ? undefined : pageCoverage(expectedPages, pictures.length) };
}
