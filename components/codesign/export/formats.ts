/** Export formats, file names and the plain-words notes about what could not be kept. Shared by the menu and the route. */

/** Said first in the export menu and kept in the web page's note: presses do not play in the HTML file until the player (V11) is in. */
export const HTML_PRESS_NOTE = 'Presses do not play in the HTML file. Its pictures and words are exact, but buttons only show.';
/** Said under the Word choice, so nobody expects the exact look from it. */
export const WORD_NOTE = 'Word keeps the words and pictures, in reading order, so you can edit the text. PDF keeps the exact look.';

export const EXPORT_FORMATS = [
  { id: 'pdf', label: 'PDF: exact look', making: 'PDF', extension: 'pdf', mime: 'application/pdf', scope: 'file' },
  { id: 'png', label: 'PNG picture, 1x', making: 'picture', extension: 'png', mime: 'image/png', scope: 'picture' },
  { id: 'png2x', label: 'PNG picture, 2x, sharper', making: 'picture', extension: 'png', mime: 'image/png', scope: 'picture' },
  { id: 'pptx', label: 'PowerPoint, one slide per board', making: 'PowerPoint', extension: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', scope: 'file' },
  { id: 'docx', label: 'Word: edit the text', making: 'Word file', extension: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', scope: 'file' },
  { id: 'svg', label: 'SVG: text stays text', making: 'SVG', extension: 'svg', mime: 'image/svg+xml', scope: 'picture' },
  { id: 'html', label: 'Web page, one file that works offline', making: 'web page', extension: 'html', mime: 'text/html; charset=utf-8', scope: 'file' },
] as const;

export type ExportFormatId = (typeof EXPORT_FORMATS)[number]['id'];

export function isExportFormat(value: unknown): value is ExportFormatId {
  return typeof value === 'string' && EXPORT_FORMATS.some((f) => f.id === value);
}

export function formatById(id: ExportFormatId) {
  return EXPORT_FORMATS.find((f) => f.id === id)!;
}

const MAX_BASE = 80;

/** A file name from the design title, with characters that break a file name removed. A board name is added for a single picture. */
export function exportFileName(title: string, extension: string, boardName?: string): string {
  const clean = (text: string) =>
    text
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\.\.+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .trim();
  let base = clean(title).slice(0, MAX_BASE).trim();
  if (!base) base = 'Codesign';
  const board = boardName ? clean(boardName).slice(0, 40).trim() : '';
  const name = board ? `${base} - ${board}` : base;
  return `${name}.${extension}`;
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** A count in words for small numbers, digits above ten. */
export function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

/** The kinds of picture the PowerPoint writer keeps, with the words used for them in a note. */
const PICTURE_KINDS: Record<string, { one: string; many: string }> = {
  'a rounded shape, kept as a picture': { one: 'rounded shape', many: 'rounded shapes' },
  'an svg drawing, kept as a picture': { one: 'svg drawing', many: 'svg drawings' },
  'words mixed with other words in one box, kept as a picture': { one: 'box of mixed text', many: 'boxes of mixed text' },
  'picture is not in the design, so it was left out': { one: 'picture', many: 'pictures' },
};

export interface ExportReportLike {
  slides?: number;
  textBoxes?: number;
  shapes?: number;
  pictures: Array<{ board: string; element: string; reason: string }>;
}

/** Plain sentences for what the PowerPoint export could not keep as editable parts. Empty when all was kept. */
export function exportNotes(report: ExportReportLike): string[] {
  const counts = new Map<string, number>();
  for (const p of report.pictures) counts.set(p.reason, (counts.get(p.reason) ?? 0) + 1);
  const notes: string[] = [];
  for (const [reason, count] of counts) {
    const kind = PICTURE_KINDS[reason];
    if (reason.endsWith('left out') || reason.includes('left out')) {
      notes.push(`${countWord(count)} ${kind?.[count === 1 ? 'one' : 'many'] ?? 'picture'}${count === 1 ? ' was' : ' were'} left out, because it is not in the design.`);
      continue;
    }
    const noun = kind ? kind[count === 1 ? 'one' : 'many'] : reason;
    const verb = count === 1 ? 'was' : 'were';
    notes.push(`${countWord(count)} ${noun} ${verb} kept as ${count === 1 ? 'a picture' : 'pictures'}, so ${count === 1 ? 'it is' : 'they are'} not editable in PowerPoint.`);
  }
  return notes;
}

export interface SizedBoard {
  id: string;
  w: number;
  h: number;
}

/** The chosen boards grouped by size, in the order each size first appears. Boards of one size share a PDF page or a slide size. */
export function sizeGroups(boards: readonly SizedBoard[], ids: readonly string[]): string[][] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const b = byId.get(id);
    if (!b) continue;
    const key = `${b.w}x${b.h}`;
    groups.set(key, [...(groups.get(key) ?? []), id]);
  }
  return [...groups.values()];
}

/** The words shown before an export when the boards need one file per size. Null when one file is enough. */
export function sizeSplitNote(format: ExportFormatId, sizes: number): string | null {
  if (sizes <= 1) return null;
  const count = `${countWord(sizes)} ${sizes === 1 ? 'size' : 'sizes'}`;
  if (format === 'pdf') return `These boards are in ${count}. Each size is a separate PDF inside one ZIP file.`;
  if (format === 'pptx') return `These boards are in ${count}. PowerPoint keeps one slide size per file, so each size is a separate PowerPoint file inside one ZIP file.`;
  return null;
}
