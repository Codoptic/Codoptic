/**
 * The words of a PDF or a Word file that a plain page read finds at the address. Both are read on this machine: the PDF
 * with the PDF reader this repository already uses (unpdf, in process), the Word file with the document reader. Nothing is
 * sent anywhere, and a file that cannot be read says why in words a person can act on.
 */
import { getDocumentProxy } from 'unpdf';
import { readDocumentBytes } from '@/lib/documents/read';

/** Larger files are not read. A plain page read stops at 2 MB of text; a PDF or Word file may be larger than that. */
export const PAGE_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** The time one PDF or Word file may take to read. */
export const PAGE_FILE_MS = 20_000;
const TITLE_MAX = 120;

export interface DocumentPage {
  title: string | null;
  text: string;
}

/** A reason a file was not read. The text is shown to the person as it is. */
export class DocumentNotRead extends Error {
  override readonly name = 'DocumentNotRead';
}

const ASCII = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** A PDF by its first bytes, whatever the address or header says. */
export const isPdfBytes = (bytes: Uint8Array): boolean => bytes.length >= 5 && ASCII(bytes, 0, 5) === '%PDF-';

/** A Word, Excel or PowerPoint file (all zip packages) by its first bytes. */
export const isZipBytes = (bytes: Uint8Array): boolean => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** The first line that can stand for a title: short, and not empty. */
function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  return line && line.length <= TITLE_MAX ? line : null;
}

/** Stops a read that takes longer than its time, and says so. The read itself is left to finish on its own. */
function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DocumentNotRead(`${what} took longer than ${ms / 1000} seconds, so it was stopped.`)), ms);
    timer.unref?.();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * The text of each page of a PDF, with the page marks "[page 1]" and so on, and the title from the document's own
 * properties or else its first line. A scan has no text layer and is said so; a locked file is said so as well.
 */
export async function readPdfPage(bytes: Uint8Array): Promise<DocumentPage> {
  return withDeadline(extractPdf(bytes), PAGE_FILE_MS, 'Reading this PDF');
}

async function extractPdf(bytes: Uint8Array): Promise<DocumentPage> {
  // The reader may hand the buffer to its worker, so it gets its own copy.
  const copy = new Uint8Array(bytes);
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    pdf = await getDocumentProxy(copy);
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items
        .filter((item) => 'str' in item && typeof item.str === 'string')
        .map((item) => `${(item as { str: string }).str}${(item as { hasEOL?: boolean }).hasEOL ? '\n' : ''}`)
        .join('')
        .trim();
      pages.push(text);
      page.cleanup();
    }
    if (pages.every((text) => !text)) throw new DocumentNotRead('This PDF has no text layer, so it looks like a scan. Its words cannot be read here.');
    const info = (await pdf.getMetadata().catch(() => null))?.info as { Title?: unknown } | undefined;
    const documentTitle = typeof info?.Title === 'string' ? info.Title.trim().replace(/\s+/g, ' ') : '';
    const title = documentTitle && documentTitle.length <= TITLE_MAX ? documentTitle : firstLine(pages[0] ?? '');
    const text = pages.map((page, index) => `[page ${index + 1}]\n${page || '(no text on this page)'}`).join('\n\n');
    return { title, text };
  } catch (error) {
    if (error instanceof DocumentNotRead) throw error;
    const name = error instanceof Error ? error.name : '';
    if (name === 'PasswordException' || /password/i.test(error instanceof Error ? error.message : '')) {
      throw new DocumentNotRead('This PDF is locked with a password, so its words were not read.');
    }
    throw new DocumentNotRead('This PDF could not be read. It may be damaged.');
  } finally {
    // The document is freed through its loading task, as the read_file PDF reader does.
    await (pdf as unknown as { loadingTask?: { destroy?: () => Promise<void> } } | undefined)?.loadingTask?.destroy?.().catch(() => undefined);
  }
}

/** The text of a Word file, with the paragraph and table locators the document reader gives, and its first line as the title. */
export async function readWordPage(bytes: Buffer, name: string): Promise<DocumentPage> {
  const read = await readDocumentBytes(bytes, name);
  if (!read.ok) throw new DocumentNotRead(`This Word file could not be read: ${read.reason}`);
  const body = read.text.replace(/^# [^\n]*\n?/, '');
  return { title: firstLine(body), text: read.text };
}
