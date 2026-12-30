/**
 * How a Tic file is named, sized and paired on its card. Pure, so the app and the server share it: no disk, no network.
 */
import type { TicFile } from './types';

const KINDS: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel workbook',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint presentation',
  'application/pdf': 'PDF',
  'text/csv': 'CSV',
  'text/plain': 'Text file',
  'text/markdown': 'Markdown',
  'image/png': 'Picture',
  'image/jpeg': 'Picture',
  'image/webp': 'Picture',
  'image/gif': 'Picture',
};

/** The words for a file's kind. A type nobody named is "File": a MIME type is never shown. */
export function kindOf(mime: string, _name: string): string {
  return KINDS[mime] ?? 'File';
}

/** Bytes as KB or MB; nothing when the size is not known. */
export function sizeOf(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The picture a document tool made of its first page: "<file> page 1.png", beside the file it shows. */
const PAGE_ONE = / page 1\.png$/;

/** Maps each document's name to its first-page picture, when one is in the same list. */
export function pageOneOf(files: TicFile[]): Map<string, TicFile> {
  const names = new Set(files.map((file) => file.name));
  const pages = new Map<string, TicFile>();
  for (const file of files) {
    if (!PAGE_ONE.test(file.name)) continue;
    const owner = file.name.replace(PAGE_ONE, '');
    if (names.has(owner)) pages.set(owner, file);
  }
  return pages;
}

/** The files to show or send as files of their own: a first-page picture is shown on its document, never as a file. */
export function splitPages(files: TicFile[]): { cards: TicFile[]; pageOf: Map<string, TicFile> } {
  const pageOf = pageOneOf(files);
  const pagePaths = new Set([...pageOf.values()].map((file) => file.path));
  return { cards: files.filter((file) => !pagePaths.has(file.path)), pageOf };
}
