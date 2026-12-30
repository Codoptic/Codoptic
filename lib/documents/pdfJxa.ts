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

/** One script, two jobs. argv: mode ('text' or 'draw'), the PDF path, the output folder, and the dots per inch. */
export const PDF_PAGES_JXA = `
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('PDFKit');

function run(argv) {
  const mode = argv[0];
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[1]));
  if (!doc || doc.pageCount === 0) return mode === 'text' ? '[]' : '0';
  const count = doc.pageCount;
  if (mode === 'text') {
    const texts = [];
    for (let i = 0; i < count; i++) {
      const s = doc.pageAtIndex(i).string;
      texts.push(s ? ObjC.unwrap(s) : '');
    }
    return JSON.stringify(texts);
  }
  const outDir = argv[2];
  const dpi = Number(argv[3]);
  const scale = dpi / 72;
  const MEDIA_BOX = 0;
  for (let i = 0; i < count; i++) {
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

async function osascript(mode: string, pdf: string, outDir: string, dpi: number): Promise<string> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-jxa-'));
  try {
    const script = path.join(work, 'pdf-pages.js');
    await writeFile(script, PDF_PAGES_JXA);
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', script, mode, pdf, outDir, String(dpi)], { timeout: 120_000 });
    return stdout.trim();
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The text of each page of a PDF, or undefined when PDFKit cannot read it. */
export async function pdfPageTexts(pdf: Buffer): Promise<string[] | undefined> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-text-'));
  try {
    const pdfPath = path.join(work, 'render.pdf');
    await writeFile(pdfPath, pdf);
    const parsed = JSON.parse(await osascript('text', pdfPath, work, 0)) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Draws each page of a PDF to page-01.png, page-02.png and so on in outDir. Returns the paths, in page order. */
export async function drawPdfPages(pdfPath: string, outDir: string, dpi = 110): Promise<string[]> {
  const count = Number(await osascript('draw', pdfPath, outDir, dpi));
  return Array.from({ length: Number.isFinite(count) ? count : 0 }, (_, i) => path.join(outDir, `page-${String(i + 1).padStart(2, '0')}.png`));
}
