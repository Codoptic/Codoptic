/**
 * Reads the text of a PDF's pages and draws each page to a PNG, with macOS PDFKit reached through
 * `osascript -l JavaScript` (JavaScript for Automation). osascript is on every Mac. The Swift interpreter is not used:
 * on a Mac without Apple's developer tools it opens an install window on the person's screen.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** One script, two jobs. argv: mode ('text' or 'draw'), the PDF path, the output folder, the dots per inch, and for draw an optional list of page numbers (counting from 1) to draw. */
export const PDF_PAGES_JXA = `
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('PDFKit');

function run(argv) {
  const mode = argv[0];
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[1]));
  // A locked file, or one PDFKit cannot read, says so: the text reader then reports why instead of giving no text.
  if (!doc) return mode === 'text' ? JSON.stringify({ error: 'cannot-open' }) : '0';
  if (doc.isLocked) return mode === 'text' ? JSON.stringify({ error: 'locked' }) : '0';
  if (!(doc.pageCount > 0)) return mode === 'text' ? JSON.stringify({ error: 'cannot-open' }) : '0';
  const count = doc.pageCount;
  if (mode === 'text') {
    const texts = [];
    for (let i = 0; i < count; i++) {
      const s = doc.pageAtIndex(i).string;
      // A page with no text answers null (NSNull) here; an empty text is what it means.
      const text = s ? ObjC.unwrap(s) : null;
      texts.push(typeof text === 'string' ? text : '');
    }
    return JSON.stringify(texts);
  }
  const outDir = argv[2];
  const dpi = Number(argv[3]);
  const scale = dpi / 72;
  const MEDIA_BOX = 0;
  const wanted = argv[4] ? argv[4].split(',').map(Number).filter((n) => n >= 1 && n <= count) : null;
  const indexes = wanted ? wanted.map((n) => n - 1) : Array.from({ length: count }, (_, i) => i);
  for (const i of indexes) {
    const page = doc.pageAtIndex(i);
    const box = page.boundsForBox(MEDIA_BOX);
    const w = Math.round(box.size.width * scale);
    const h = Math.round(box.size.height * scale);
    const size = $.NSMakeSize(w, h);
    // White first, so a page with no fill is a white page and not a transparent one.
    const image = $.NSImage.alloc.initWithSize(size);
    image.lockFocus;
    $.NSColor.whiteColor.setFill;
    $.NSRectFill($.NSMakeRect(0, 0, w, h));
    page.thumbnailOfSizeForBox(size, MEDIA_BOX).drawInRect($.NSMakeRect(0, 0, w, h));
    image.unlockFocus;
    const rep = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
    const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
    const name = outDir + '/page-' + String(i + 1).padStart(2, '0') + '.png';
    png.writeToFileAtomically(name, true);
  }
  return String(count);
}
`;

/** Output from osascript can be large: the text of a long PDF runs to megabytes. The limit is generous, not unbounded. */
const OUTPUT_LIMIT = 512 * 1024 * 1024;

async function osascript(mode: string, pdf: string, outDir: string, dpi: number, pages?: number[]): Promise<string> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-jxa-'));
  try {
    const script = path.join(work, 'pdf-pages.js');
    await writeFile(script, PDF_PAGES_JXA);
    const extra = pages ? [pages.join(',')] : [];
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', script, mode, pdf, outDir, String(dpi), ...extra], { timeout: 120_000, maxBuffer: OUTPUT_LIMIT });
    return stdout.trim();
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export type PageTexts = { ok: true; texts: string[] } | { ok: false; reason: string };

/** The text of each page of a PDF. A locked or unreadable file says so, rather than giving empty text. */
export async function pdfPageTextsResult(pdf: Buffer): Promise<PageTexts> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-text-'));
  try {
    const pdfPath = path.join(work, 'render.pdf');
    await writeFile(pdfPath, pdf);
    const parsed = JSON.parse(await osascript('text', pdfPath, work, 0)) as unknown;
    if (Array.isArray(parsed)) return { ok: true, texts: parsed as string[] };
    if ((parsed as { error?: string })?.error === 'locked') return { ok: false, reason: 'The PDF is locked with a password, so its text cannot be read.' };
    return { ok: false, reason: 'The PDF cannot be read.' };
  } catch (error) {
    return { ok: false, reason: `The PDF cannot be read: ${error instanceof Error ? error.message.slice(0, 160) : 'osascript failed'}` };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The text of each page of a PDF, or undefined when it cannot be read. */
export async function pdfPageTexts(pdf: Buffer): Promise<string[] | undefined> {
  const r = await pdfPageTextsResult(pdf);
  return r.ok ? r.texts : undefined;
}

/**
 * Draws pages of a PDF to page-01.png, page-02.png and so on in outDir, and returns their paths in page order. With `pages`
 * (counting from 1) only those pages are drawn, so a long PDF costs no more than the pages asked for.
 */
export async function drawPdfPages(pdfPath: string, outDir: string, dpi = 110, pages?: number[]): Promise<string[]> {
  const count = Number(await osascript('draw', pdfPath, outDir, dpi, pages));
  const total = Number.isFinite(count) ? count : 0;
  const numbers = pages ? pages.filter((n) => n >= 1 && n <= total) : Array.from({ length: total }, (_, i) => i + 1);
  return numbers.map((n) => path.join(outDir, `page-${String(n).padStart(2, '0')}.png`));
}
