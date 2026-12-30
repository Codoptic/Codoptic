import { pdfPageTexts } from '../contents';
/**
 * Reads PDF text a page at a time, through the shared page-text reader in contents.ts. A scanned page has no text layer;
 * it is said so, and a picture of it can be asked for instead.
 */
export const PDF_PAGES_PER_READ = 20;
const DEFAULT_PAGES = 10;

export interface PdfReading {
  text: string;
  pages: number;
  scannedPages: number[];
}

export function parsePdfPages(spec: string | undefined, total: number): { from: number; to: number } | { error: string } {
  if (spec === undefined || spec.trim() === '') return { from: 1, to: Math.min(total, DEFAULT_PAGES) };
  const m = /^(\d+)(?:\s*-\s*(\d*))?$/.exec(spec.trim());
  if (!m) return { error: `pages must look like "3", "2-5" or "4-", not "${spec.slice(0, 40)}".` };
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : m[2] === '' ? total : Number(m[2]);
  if (from < 1 || to < from) return { error: `pages "${spec}" is not a valid range (pages count from 1).` };
  if (from > total) return { error: `This PDF has ${total} page${total === 1 ? '' : 's'}; page ${from} does not exist.` };
  const clamped = Math.min(to, total);
  if (clamped - from + 1 > PDF_PAGES_PER_READ) return { error: `Ask for at most ${PDF_PAGES_PER_READ} pages at a time. For example pages "${from}-${from + PDF_PAGES_PER_READ - 1}".` };
  return { from, to: clamped };
}

export async function readPdfText(bytes: Uint8Array, spec?: string): Promise<PdfReading | { error: string }> {
  if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return { error: 'it is not a PDF file.' };
  // The page text comes from the shared reader (contents.ts), the same one the report contents use.
  const texts = await pdfPageTexts(Buffer.from(bytes));
  if (!texts || texts.length === 0) return { error: 'its text cannot be read on this Mac right now. It may be encrypted or damaged.' };
  const range = parsePdfPages(spec, texts.length);
  if ('error' in range) return range;
  const parts: string[] = [];
  const scanned: number[] = [];
  for (let n = range.from; n <= range.to; n++) {
    const text = (texts[n - 1] ?? '').trim();
    if (!text) scanned.push(n);
    parts.push(`## Page ${n}\n${text || '(no text layer on this page: it is probably a scan. Ask for its picture to look at it.)'}`);
  }
  const more = range.to < texts.length ? `\n\n${texts.length - range.to} more page(s): ask for pages "${range.to + 1}-${Math.min(texts.length, range.to + PDF_PAGES_PER_READ)}".` : '';
  return { text: `${parts.join('\n\n')}${more}`, pages: texts.length, scannedPages: scanned };
}
