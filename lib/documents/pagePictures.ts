/**
 * One picture per page of a document, so the agent can look at what was drawn. Uses LibreOffice to make a PDF when it
 * is installed, then macOS PDFKit (through the `swift` interpreter, already on the Mac) to draw each page. Without
 * LibreOffice it falls back to the Quick Look thumbnail, which is page one only, and says so.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findSoffice, renderToPdf } from './render';

const run = promisify(execFile);

/** Draws each PDF page to a PNG at the given resolution. Printed: the page count. */
export const PDF_PAGES_SWIFT = `
import Foundation
import PDFKit
import AppKit
let args = CommandLine.arguments
guard args.count == 4, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])), let dpi = Double(args[3]) else { exit(2) }
let outDir = URL(fileURLWithPath: args[2])
let scale = CGFloat(dpi / 72.0)
for i in 0..<doc.pageCount {
    guard let page = doc.page(at: i) else { continue }
    let box = page.bounds(for: .mediaBox)
    let w = Int(box.width * scale), h = Int(box.height * scale)
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { continue }
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current = ctx
    let cg = ctx!.cgContext
    cg.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    cg.fill(CGRect(x: 0, y: 0, width: w, height: h))
    cg.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: cg)
    NSGraphicsContext.restoreGraphicsState()
    if let png = rep.representation(using: .png, properties: [:]) {
        try? png.write(to: outDir.appendingPathComponent(String(format: "page-%02d.png", i + 1)))
    }
}
print(doc.pageCount)
`;

export interface PagePictures {
  ok: boolean;
  /** Paths of the PNG pictures, in page order. */
  pictures: string[];
  /** Set when the pictures do not cover every page, or the look could not be drawn. Says what is missing. */
  partial?: string;
}

/** The draw path needs a real page list; a fallback never claims to cover more than it draws. */
export function pageCoverage(expectedPages: number, drawn: number): string | undefined {
  if (drawn === expectedPages) return undefined;
  return `${drawn} of ${expectedPages} pages could be drawn`;
}

async function swiftPages(pdf: string, outDir: string, dpi: number): Promise<{ count: number } | { error: string }> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'swift-pages-'));
  const script = path.join(work, 'pdfpages.swift');
  try {
    await writeFile(script, PDF_PAGES_SWIFT);
    const { stdout } = await run('swift', [script, pdf, outDir, String(dpi)], { timeout: 120_000 });
    return { count: Number(stdout.trim()) };
  } catch (error) {
    return { error: error instanceof Error ? error.message.slice(0, 200) : 'swift failed' };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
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

/** Draws the pages of one file into `outDir` as page-01.png, page-02.png and so on. */
export async function drawPages(file: string, outDir: string, expectedPages: number, dpi = 110): Promise<PagePictures> {
  await mkdir(outDir, { recursive: true });
  if (!(await findSoffice())) {
    const err = await quickLook(file, outDir);
    if (err) return { ok: false, pictures: [], partial: err };
    return { ok: true, pictures: [path.join(outDir, 'page-01.png')], partial: `LibreOffice is not installed: only page 1 was drawn (Quick Look). ${pageCoverage(expectedPages, 1) ?? ''}`.trim() };
  }
  const rendered = await renderToPdf(file);
  if (!rendered.ok) return { ok: false, pictures: [], partial: rendered.reason };
  const pdfPath = path.join(outDir, 'render.pdf');
  await writeFile(pdfPath, rendered.pdf);
  const drawn = await swiftPages(pdfPath, outDir, dpi);
  if ('error' in drawn) return { ok: false, pictures: [], partial: `The pages could not be drawn: ${drawn.error}` };
  const pictures = Array.from({ length: drawn.count }, (_, i) => path.join(outDir, `page-${String(i + 1).padStart(2, '0')}.png`));
  return { ok: true, pictures, partial: pageCoverage(expectedPages, drawn.count) };
}
