import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolImage } from '@/lib/agent/providers/types';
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

/** The time a PDF read may take. `CODE_SPACE_PDF_BUDGET_MS` lowers it (tests, small machines); it never goes above the default. */
function pdfTimeBudgetMs(): number {
  const value = Number(process.env.CODE_SPACE_PDF_BUDGET_MS);
  return Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), PDF_TIME_BUDGET_MS) : PDF_TIME_BUDGET_MS;
}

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
  /** The picture itself, for a model that takes images. */
  images?: ToolImage[];
}

/** The longest side a model needs: larger pictures are shrunk to this (Anthropic and OpenAI resize to about this anyway). */
export const IMAGE_MAX_EDGE = 1568;
/** The most raw bytes sent as one picture (about 5 MB once base64-encoded, the smallest provider limit). */
const IMAGE_MAX_SEND_BYTES = 3.5 * 1024 * 1024;
/** Beyond this the file is not even loaded. */
export const IMAGE_MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Without a way to shrink it, a picture can still go as it is up to this side (the providers' own cap is 8000). */
const IMAGE_MAX_PASS_EDGE = 8000;

function sniffMediaType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  if (bytes.length > 8 && bytes[0] === 0x89 && ascii(1, 3) === 'PNG') return 'image/png';
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.length > 6 && ascii(0, 3) === 'GIF') return 'image/gif';
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** Shrinks to fit IMAGE_MAX_EDGE with sharp when this install has it. Null when it is missing or cannot read the file. */
async function shrinkImage(bytes: Buffer, mediaType: string): Promise<{ bytes: Buffer; mediaType: string; width: number; height: number } | null> {
  try {
    const sharp = (await import('sharp')).default;
    const base = () => sharp(bytes, { failOn: 'none' }).rotate().resize({ width: IMAGE_MAX_EDGE, height: IMAGE_MAX_EDGE, fit: 'inside', withoutEnlargement: true });
    const keepsAlpha = mediaType === 'image/png' || mediaType === 'image/gif' || mediaType === 'image/webp';
    let out = await (keepsAlpha ? base().png({ compressionLevel: 9 }) : base().jpeg({ quality: 85 })).toBuffer({ resolveWithObject: true });
    let type = keepsAlpha ? 'image/png' : 'image/jpeg';
    if (out.data.length > IMAGE_MAX_SEND_BYTES) {
      // A busy screenshot can stay large as PNG; JPEG is the way to fit it.
      out = await base().flatten({ background: '#ffffff' }).jpeg({ quality: 70 }).toBuffer({ resolveWithObject: true });
      type = 'image/jpeg';
    }
    if (out.data.length > IMAGE_MAX_SEND_BYTES) return null;
    return { bytes: out.data, mediaType: type, width: out.info.width, height: out.info.height };
  } catch {
    return null;
  }
}

/**
 * read_file on an image for a model that takes images: the picture itself, shrunk to what a model can use, with its
 * facts in the text. Anything that cannot be sent (not a PNG/JPEG/GIF/WebP, too big, unreadable) gets the plain
 * description instead, so the call never fails because of the picture.
 */
export async function loadImageForModel(abs: string, rel: string, visionAvailable: boolean): Promise<RichReadResult> {
  const described = () => describeImage(abs, rel, visionAvailable);
  const info = await fs.stat(abs);
  if (info.size > IMAGE_MAX_FILE_BYTES) {
    const base = await described();
    return { content: `${base.content}\nThe file is too large to send (limit ${formatBytes(IMAGE_MAX_FILE_BYTES)}).` };
  }
  const bytes = await fs.readFile(abs);
  const mediaType = sniffMediaType(bytes);
  const size = imageSize(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!mediaType || !size) return described();
  const type = IMAGE_TYPES[path.extname(abs).toLowerCase()] ?? 'image';
  const facts = `${rel} is a ${type} image, ${size.width} x ${size.height} pixels, ${formatBytes(info.size)}.`;
  const longest = Math.max(size.width, size.height);
  let sent: { bytes: Buffer; mediaType: string; width: number; height: number } = { bytes, mediaType, width: size.width, height: size.height };
  if (longest > IMAGE_MAX_EDGE || bytes.length > IMAGE_MAX_SEND_BYTES) {
    const shrunk = await shrinkImage(bytes, mediaType);
    if (shrunk) sent = shrunk;
    else if (longest > IMAGE_MAX_PASS_EDGE || bytes.length > IMAGE_MAX_SEND_BYTES) {
      return { content: `${facts}\nIt is too large to send as it is and cannot be shrunk here, so it is not attached. ${(await described()).content.split('\n').slice(1).join('\n')}`.trim() };
    }
  }
  const scaled = sent.width !== size.width || sent.height !== size.height ? ` It is shown at ${sent.width} x ${sent.height} (reduced to fit).` : '';
  return { content: `${facts}${scaled}\nThe picture is attached to this result.`, images: [{ mediaType: sent.mediaType, data: sent.bytes.toString('base64') }] };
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
    const { getDocumentProxy } = await import('unpdf');
    const budgetMs = pdfTimeBudgetMs();
    // Set when the time ran out: the loop below stops opening pages and the document is released (QA pass 1 READ-2).
    let stopped = false;
    let opened: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
    const work = (async () => {
      const pdf = await getDocumentProxy(bytes);
      opened = pdf;
      if (stopped) return undefined as unknown as RichReadResult;
      const range = parsePageRange(pages, pdf.numPages);
      if ('error' in range) return { content: range.error, isError: true, recoverable: true } as RichReadResult;
      // Only the asked-for pages are opened; the whole file used to be extracted and then cut (QA pass 1 READ-1). The text is
      // joined the way unpdf's own extractText joins it.
      const selected: string[] = [];
      for (let number = range.from; number <= range.to; number += 1) {
        if (stopped) return undefined as unknown as RichReadResult;
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        selected.push(content.items.filter((item) => 'str' in item && item.str != null).map((item) => `${(item as { str: string }).str}${(item as { hasEOL?: boolean }).hasEOL ? '\n' : ''}`).join(''));
        page.cleanup();
      }
      const body = selected.map((value, index) => `## Page ${range.from + index}\n${value.trim() || '(no text on this page)'}`).join('\n\n');
      const empty = selected.every((value) => !value.trim());
      const more = range.to < pdf.numPages ? `\n\n${pdf.numPages - range.to} more page${pdf.numPages - range.to === 1 ? '' : 's'}: pass pages "${range.to + 1}-${Math.min(pdf.numPages, range.to + PDF_PAGES_PER_CALL)}" to continue.` : '';
      const header = `# ${rel}: pages ${range.from}-${range.to} of ${pdf.numPages}${range.explicit ? '' : ' (the first pages; pass pages to choose others)'}`;
      const scanned = empty
        ? `\n\nThese pages have no text layer, so this is probably a scan. ${ocrAvailable ? 'ocr_document can read it (it sends the file to an OCR service).' : 'OCR is not configured here.'}`
        : '';
      return { content: clip(`${header}\n\n${body}${scanned}${more}`) } as RichReadResult;
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RichReadResult>((resolve) => {
      timer = setTimeout(() => {
        stopped = true;
        // pdf.js frees the document through its loading task; a failure to free it must not stop the timeout from answering.
        try {
          void (opened as unknown as { loadingTask?: { destroy?: () => Promise<void> } } | undefined)?.loadingTask?.destroy?.().catch(() => undefined);
        } catch {
          /* already released */
        }
        resolve({ content: `Reading ${rel} took longer than ${budgetMs >= 1000 ? `${budgetMs / 1000} s` : `${budgetMs} ms`}, so it was stopped. Try a smaller page range.`, isError: true, recoverable: true });
      }, budgetMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return { content: `Could not read ${rel} as a PDF: ${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'}. It may be encrypted or damaged.`, isError: true, recoverable: true };
  }
}
