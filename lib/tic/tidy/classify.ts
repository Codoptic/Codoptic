/**
 * Groups files by what they are, from the name and the extension only. Nothing inside a file is opened here, so this is safe
 * for private folders. Names are the person's words: they are only read, never run.
 */
import path from 'node:path';

export const GROUPS = [
  'Screenshots',
  'Installers',
  'Invoices and receipts',
  'Photos',
  'Documents',
  'Spreadsheets',
  'Archives',
  'Media',
] as const;
export type Group = (typeof GROUPS)[number];

/** The folder duplicates are sent to, inside the folder being tidied. */
export const DUPLICATES_FOLDER = '_Duplicates';

const IMAGE = new Set(['jpg', 'jpeg', 'heic', 'heif', 'png', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'raw', 'cr2', 'nef', 'dng']);
const INSTALLER = new Set(['dmg', 'pkg', 'exe', 'msi', 'iso']);
const DOCUMENT = new Set(['pdf', 'doc', 'docx', 'pages', 'txt', 'md', 'rtf', 'odt', 'ppt', 'pptx', 'key']);
const SHEET = new Set(['xls', 'xlsx', 'csv', 'numbers', 'ods']);
const ARCHIVE = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', '7z', 'rar']);
const MEDIA = new Set(['mp4', 'mov', 'm4v', 'mp3', 'm4a', 'wav', 'aac', 'flac']);
const SCREENSHOT = /^(screenshot|screen shot|screen recording|cleanshot)\b/i;
const INVOICE = /invoice|receipt|statement|\bbill\b/i;

/** The group a top-level file belongs to, or undefined when Tic does not sort that kind yet. */
export function groupOf(name: string): Group | undefined {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (SCREENSHOT.test(name) && IMAGE.has(ext)) return 'Screenshots';
  if (INSTALLER.has(ext)) return 'Installers';
  if (INVOICE.test(name) && (ext === 'pdf' || IMAGE.has(ext))) return 'Invoices and receipts';
  if (IMAGE.has(ext)) return 'Photos';
  if (DOCUMENT.has(ext)) return 'Documents';
  if (SHEET.has(ext)) return 'Spreadsheets';
  if (ARCHIVE.has(ext)) return 'Archives';
  if (MEDIA.has(ext)) return 'Media';
  return undefined;
}
