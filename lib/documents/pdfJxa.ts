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

/** One script, three jobs. argv: mode ('text', 'draw' or 'count'), the PDF path, the output folder, dpi, pages ('all' or '1,4,9'). */
export const PDF_PAGES_JXA = `
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('PDFKit');

function run(argv) {
  const mode = argv[0];
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[1]));
  if (!doc) return JSON.stringify({ error: 'cannot-open' });
  if (doc.isLocked) return JSON.stringify({ error: 'locked' });
  // A file PDFKit cannot read gives no page count (or zero): that is unreadable, not an empty document.
  const count = Number(doc.pageCount);
  if (!count) return JSON.stringify({ error: 'cannot-open' });
  if (mode === 'count') return JSON.stringify({ count: count });
  if (mode === 'text') {
    const texts = [];
    for (let i = 0; i < count; i++) {
      const s = doc.pageAtIndex(i).string;
      texts.push(s ? ObjC.unwrap(s) : '');
    }
    return JSON.stringify({ texts: texts });
  }
  const outDir = argv[2];
  const scale = Number(argv[3]) / 72;
  const want = argv[4] === 'all' ? null : argv[4].split(',').map(Number);
  const MEDIA_BOX = 0;
  const done = [];
  for (let i = 0; i < count; i++) {
    if (want && want.indexOf(i + 1) < 0) continue;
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
    done.push(i + 1);
  }
  return JSON.stringify({ drawn: done });
}
`;

/** Output from osascript can be large: the text of a long PDF runs to megabytes. The limit is generous, not unbounded. */
const OUTPUT_LIMIT = 512 * 1024 * 1024;

async function osascript(args: string[]): Promise<string> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-jxa-'));
  try {
    const script = path.join(work, 'pdf-pages.js');
    await writeFile(script, PDF_PAGES_JXA);
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', script, ...args], { timeout: 300_000, maxBuffer: OUTPUT_LIMIT });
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
    const parsed = JSON.parse(await osascript(['text', pdfPath, work, '72', 'all'])) as { texts?: string[]; error?: string };
    if (parsed.error === 'locked') return { ok: false, reason: 'The PDF is locked with a password, so its text cannot be read.' };
    if (parsed.error || !Array.isArray(parsed.texts)) return { ok: false, reason: 'The PDF cannot be read.' };
    return { ok: true, texts: parsed.texts };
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
 * Draws the chosen pages of a PDF to page-01.png and so on in outDir. Without a list, every page is drawn.
 * Returns the paths, in page order.
 */
export async function drawPdfPages(pdfPath: string, outDir: string, dpi = 110, pages?: number[]): Promise<string[]> {
  const info = JSON.parse(await osascript(['count', pdfPath, outDir, String(dpi), 'all'])) as { count?: number; error?: string };
  if (info.error || !info.count) return [];
  const wanted = pages ? pages.filter((p) => p >= 1 && p <= (info.count ?? 0)) : undefined;
  const list = wanted ? wanted.join(',') : 'all';
  const out = JSON.parse(await osascript(['draw', pdfPath, outDir, String(dpi), list])) as { drawn?: number[] };
  return (out.drawn ?? []).map((n) => path.join(outDir, `page-${String(n).padStart(2, '0')}.png`));
}
