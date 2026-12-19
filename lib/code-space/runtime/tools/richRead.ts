import { promises as fs } from 'node:fs';
import path from 'node:path';
import { clip } from './shared';

/**
 * What `read_file` returns for a PDF or an image, instead of "binary file".
 *
 * Neither is sent anywhere. A PDF's text is read on this machine, a page range at a time. An image is described by its
 * header (type, size) and the model is pointed at `analyze_image`, which is a deliberate call to a vision model, so
 * nothing leaves the project just because a file was opened.
 */
export const MAX_PDF_BYTES = 32 * 1024 * 1024;
export const PDF_PAGES_PER_CALL = 20;
const PDF_DEFAULT_PAGES = 10;
const PDF_TIME_BUDGET_MS = 20_000;

export function isPdfPath(file: string): boolean {
  return /\.pdf$/i.test(file);
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'PNG', '.jpg': 'JPEG', '.jpeg': 'JPEG', '.gif': 'GIF', '.webp': 'WebP', '.bmp': 'BMP', '.ico': 'ICO', '.avif': 'AVIF' };
// SVG is not here on purpose: it is XML text, and read_file should show its markup.

export function isImagePath(file: string): boolean {
  return Object.prototype.hasOwnProperty.call(IMAGE_TYPES, path.extname(file).toLowerCase());
}

/** Pixel size from the file header, or null when the header is not one we read. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  if (bytes.length >= 24 && ascii(1, 3) === 'PNG') return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length >= 10 && ascii(0, 3) === 'GIF') return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4);
    if (kind === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (kind === 'VP8L') {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { width: ((bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) >>> 0) + 1, height: ((bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) >>> 0) + 1 };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = view.getUint16(offset + 2);
      // Start-of-frame markers carry the size; 0xc4, 0xc8 and 0xcc share the range but do not.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      offset += 2 + length;
    }
  }
  return null;
}

export interface RichReadResult {
  content: string;
  isError?: boolean;
  recoverable?: boolean;
}

export async function describeImage(abs: string, rel: string, visionAvailable: boolean): Promise<RichReadResult> {
  const info = await fs.stat(abs);
  const type = IMAGE_TYPES[path.extname(abs).toLowerCase()] ?? 'image';
  const head = new Uint8Array(await readHead(abs, 64 * 1024));
  const size = imageSize(head);
  const facts = `${rel} is a ${type} image${size ? `, ${size.width} x ${size.height} pixels` : ''}, ${formatBytes(info.size)}.`;
  const next = visionAvailable
    ? `You cannot see the pixels from here. To look at it, call analyze_image with path "${rel}" and a specific question (what to look for). That sends the image to a vision model.`
    : 'Reading the pixels needs a vision model, and none is configured here (analyze_image is unavailable). Ask the user to describe it, or to share its text.';
  return { content: `${facts}\n${next}` };
}

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} bytes`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / 1024 / 1024).toFixed(1)} MiB`;
}

/** "3", "2-5" or "4-" (to the last page) into a 1-based inclusive range inside [1, total]. */
export function parsePageRange(input: unknown, total: number): { from: number; to: number; explicit: boolean } | { error: string } {
  if (input === undefined || input === null || input === '') {
    return { from: 1, to: Math.min(total, PDF_DEFAULT_PAGES), explicit: false };
  }
  const text = String(input).trim();
  const match = /^(\d+)(?:\s*-\s*(\d*))?$/.exec(text);
  if (!match) return { error: `pages must look like "3", "2-5" or "4-", not "${text.slice(0, 40)}".` };
  const from = Number(match[1]);
  const to = match[2] === undefined ? from : match[2] === '' ? total : Number(match[2]);
  if (from < 1 || to < from) return { error: `pages "${text}" is not a valid range (pages count from 1).` };
  if (from > total) return { error: `This PDF has ${total} page${total === 1 ? '' : 's'}; page ${from} does not exist.` };
  const clamped = Math.min(to, total);
  if (clamped - from + 1 > PDF_PAGES_PER_CALL) return { error: `Ask for at most ${PDF_PAGES_PER_CALL} pages at a time (got ${clamped - from + 1}). For example pages "${from}-${from + PDF_PAGES_PER_CALL - 1}".` };
  return { from, to: clamped, explicit: true };
}

export async function readPdf(abs: string, rel: string, pages: unknown, ocrAvailable: boolean): Promise<RichReadResult> {
  const info = await fs.stat(abs);
  if (info.size > MAX_PDF_BYTES) {
    return { content: `${rel} is ${formatBytes(info.size)}, over the ${formatBytes(MAX_PDF_BYTES)} limit for reading a PDF.`, isError: true, recoverable: true };
  }
  const bytes = new Uint8Array(await fs.readFile(abs));
  if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return { content: `${rel} is not a PDF file (it does not start with %PDF-).`, isError: true, recoverable: true };
  try {
    const { getDocumentProxy, extractText } = await import('unpdf');
    const work = (async () => {
      const pdf = await getDocumentProxy(bytes);
      const range = parsePageRange(pages, pdf.numPages);
      if ('error' in range) return { content: range.error, isError: true, recoverable: true } as RichReadResult;
      const { text } = await extractText(pdf, { mergePages: false });
      const perPage = Array.isArray(text) ? text : [text];
      const selected = perPage.slice(range.from - 1, range.to);
      const body = selected.map((value, index) => `## Page ${range.from + index}\n${value.trim() || '(no text on this page)'}`).join('\n\n');
      const empty = selected.every((value) => !value.trim());
      const more = range.to < pdf.numPages ? `\n\n${pdf.numPages - range.to} more page${pdf.numPages - range.to === 1 ? '' : 's'}: pass pages "${range.to + 1}-${Math.min(pdf.numPages, range.to + PDF_PAGES_PER_CALL)}" to continue.` : '';
      const header = `# ${rel}: pages ${range.from}-${range.to} of ${pdf.numPages}${range.explicit ? '' : ' (the first pages; pass pages to choose others)'}`;
      const scanned = empty
        ? `\n\nThese pages have no text layer, so this is probably a scan. ${ocrAvailable ? 'ocr_document can read it (it sends the file to an OCR service).' : 'OCR is not configured here.'}`
        : '';
      return { content: clip(`${header}\n\n${body}${scanned}${more}`) } as RichReadResult;
    })();
    const timeout = new Promise<RichReadResult>((resolve) => setTimeout(() => resolve({ content: `Reading ${rel} took longer than ${PDF_TIME_BUDGET_MS / 1000} s, so it was stopped. Try a smaller page range.`, isError: true, recoverable: true }), PDF_TIME_BUDGET_MS).unref?.());
    return await Promise.race([work, timeout]);
  } catch (error) {
    return { content: `Could not read ${rel} as a PDF: ${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'}. It may be encrypted or damaged.`, isError: true, recoverable: true };
  }
}
