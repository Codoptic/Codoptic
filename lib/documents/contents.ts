/**
 * Page numbers for a report's contents. The numbers come from the pages as they are drawn, not from an estimate: the
 * report is rendered, each heading's page is read from the text, and the contents are written again until the numbers
 * stop changing. The page text is read with macOS PDFKit through the `swift` interpreter, as the page pictures are.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const PDF_TEXT_SWIFT = `
import Foundation
import PDFKit
let args = CommandLine.arguments
guard args.count > 1, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else { print("[]"); exit(1) }
var pages: [String] = []
for i in 0..<doc.pageCount { pages.append(doc.page(at: i)?.string ?? "") }
let data = try! JSONSerialization.data(withJSONObject: pages)
print(String(data: data, encoding: .utf8)!)
`;

/** The page, counted from 1, on which each title stands alone as a line. Contents lines carry numbers, so they do not match. */
export function headingPages(pageTexts: string[], titles: string[]): (number | undefined)[] {
  return titles.map((title) => {
    const index = pageTexts.findIndex((text) => text.split(/\r?\n|\r/).some((line) => line.trim() === title));
    return index < 0 ? undefined : index + 1;
  });
}

/** Reads the text of each page of a PDF. Undefined when the Mac cannot read it. */
export async function pdfPageTexts(pdf: Buffer): Promise<string[] | undefined> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'pdf-text-'));
  try {
    const pdfPath = path.join(work, 'render.pdf');
    const script = path.join(work, 'pdftext.swift');
    await writeFile(pdfPath, pdf);
    await writeFile(script, PDF_TEXT_SWIFT);
    const { stdout } = await run('swift', [script, pdfPath], { timeout: 120_000 });
    const parsed = JSON.parse(stdout.trim()) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
