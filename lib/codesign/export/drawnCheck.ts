/**
 * Checks a drawn file: the PDF that LibreOffice makes from a deck or flyer. Every word is read with its position, and the
 * check fails when two text boxes overlap, when a word leaves the page, when a table runs past an edge, or when a table crosses a title. Only the drawn
 * file counts: the boxes the layout computed are not trusted for this.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkTableFit } from './tableFit';

const run = promisify(execFile);

/** The same sentence the other LibreOffice checks give when it is not on this computer. */
const NOT_INSTALLED = 'LibreOffice is not installed, so the look of the file could not be checked';

/** Runs LibreOffice. When it cannot be started at all, the error says plainly that it is not installed instead of "spawn soffice ENOENT". */
async function runSoffice(args: string[], timeout: number): Promise<void> {
  try {
    await run('soffice', args, { timeout });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(NOT_INSTALLED);
    throw error;
  }
}

export interface DrawnBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface DrawnIssue {
  page: number;
  kind: 'overlap' | 'off-page';
  detail: string;
}

export interface DrawnPage {
  width: number;
  height: number;
  boxes: DrawnBox[];
}

/** Two boxes overlap when they share more than this share of the smaller box, on both axes. */
const OVERLAP_SHARE = 0.2;
/** Words may sit this many points past the page edge (rounding) before they count as off the page. */
const EDGE_TOLERANCE = 1;

/** Reads every text box of each page of a PDF with its position in points, top-left origin. */
export async function readDrawnPages(bytes: Uint8Array): Promise<DrawnPage[]> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(bytes);
  const pages: DrawnPage[] = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const boxes: DrawnBox[] = [];
    for (const item of content.items as Array<{ str?: string; transform: number[]; width: number; height: number }>) {
      if (!item.str || !item.str.trim()) continue;
      const [, , , , x, baseline] = item.transform as [number, number, number, number, number, number];
      const h = item.height || Math.abs(item.transform[3] ?? 0) || 1;
      boxes.push({
        text: item.str,
        x0: x,
        x1: x + item.width,
        y0: view.height - (baseline + h * 0.8),
        y1: view.height - baseline + h * 0.2,
      });
    }
    pages.push({ width: view.width, height: view.height, boxes });
  }
  return pages;
}

function shareOverlap(a: DrawnBox, b: DrawnBox): boolean {
  const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (ix <= 0 || iy <= 0) return false;
  const minW = Math.min(a.x1 - a.x0, b.x1 - b.x0);
  const minH = Math.min(a.y1 - a.y0, b.y1 - b.y0);
  return ix > OVERLAP_SHARE * minW && iy > OVERLAP_SHARE * minH;
}

/** The issues in a drawn file. An empty list means it passes. */
export function checkDrawnPages(pages: DrawnPage[]): DrawnIssue[] {
  const issues: DrawnIssue[] = [];
  pages.forEach((p, pi) => {
    const page = pi + 1;
    for (const b of p.boxes) {
      if (b.x0 < -EDGE_TOLERANCE || b.y0 < -EDGE_TOLERANCE || b.x1 > p.width + EDGE_TOLERANCE || b.y1 > p.height + EDGE_TOLERANCE) {
        issues.push({ page, kind: 'off-page', detail: `"${b.text.slice(0, 40)}" leaves the page` });
      }
    }
    for (let i = 0; i < p.boxes.length; i += 1) {
      for (let j = i + 1; j < p.boxes.length; j += 1) {
        const a = p.boxes[i]!;
        const c = p.boxes[j]!;
        if (shareOverlap(a, c)) issues.push({ page, kind: 'overlap', detail: `"${a.text.slice(0, 30)}" overlaps "${c.text.slice(0, 30)}"` });
      }
    }
  });
  return issues;
}

/** Draws a PPTX or DOCX-style office file to PDF with LibreOffice, in a scratch folder. */
export async function drawWithLibreOffice(file: Uint8Array, name: string): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), 'codoptic-draw-'));
  try {
    const src = join(dir, name);
    await writeFile(src, file);
    await runSoffice(['-env:UserInstallation=file://' + join(dir, 'profile'), '--headless', '--convert-to', 'pdf', '--outdir', dir, src], 120_000);
    return new Uint8Array(await readFile(join(dir, name.replace(/\.[^.]+$/, '') + '.pdf')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Draws a file with LibreOffice, reads it back and returns the issues. */
export async function checkDrawnFile(file: Uint8Array, name: string): Promise<DrawnIssue[]> {
  const pages = await readDrawnPages(await drawWithLibreOffice(file, name));
  return [...checkDrawnPages(pages), ...(/\.pptx$/i.test(name) ? checkTableFit(file, pages) : [])];
}

/** Draws many files in one LibreOffice run and returns the issues of each, in the same order. */
export async function checkDrawnFiles(files: Array<{ name: string; bytes: Uint8Array }>): Promise<DrawnIssue[][]> {
  const dir = await mkdtemp(join(tmpdir(), 'codoptic-draw-'));
  try {
    const paths: string[] = [];
    for (const f of files) {
      const src = join(dir, f.name);
      await writeFile(src, f.bytes);
      paths.push(src);
    }
    await runSoffice(['-env:UserInstallation=file://' + join(dir, 'profile'), '--headless', '--convert-to', 'pdf', '--outdir', dir, ...paths], 600_000);
    const out: DrawnIssue[][] = [];
    for (const f of files) {
      const pdf = new Uint8Array(await readFile(join(dir, f.name.replace(/\.[^.]+$/, '') + '.pdf')));
      const pages = await readDrawnPages(pdf);
      out.push([...checkDrawnPages(pages), ...(/\.pptx$/i.test(f.name) ? checkTableFit(f.bytes, pages) : [])]);
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
