/**
 * Changes a file from one kind to another. Markdown becomes a Word report and CSV becomes a workbook, both through the
 * engine, so they need no LibreOffice. Word, PowerPoint and Excel become PDF through LibreOffice, and say so when it is
 * not installed. CSV cells are always text or numbers, never formulas, so a cell that starts with "=" stays text.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getDocumentProxy } from 'unpdf';
import { createDocument, freshPath, safeName } from './index';
import type { DocumentModel, Block, Sheet } from './model';
import { renderToPdf, findSoffice } from './render';
import type { Finder } from './recalculate';

export const MAX_CSV_ROWS = 50_000;
export const MAX_MARKDOWN_BLOCKS = 500;

/** Splits one CSV text into rows of cells. Handles quoted cells, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/** A CSV file as a one-sheet workbook: the first row is the header, numeric columns hold numbers. */
export function csvToSheetModel(text: string, title: string): { ok: true; model: DocumentModel } | { ok: false; reason: string } {
  const rows = parseCsv(text);
  if (!rows.length) return { ok: false, reason: 'the CSV file is empty' };
  if (rows.length - 1 > MAX_CSV_ROWS) return { ok: false, reason: `the CSV has more than ${MAX_CSV_ROWS} rows` };
  const [header, ...body] = rows;
  const width = Math.max(...rows.map((r) => r.length));
  const columns = Array.from({ length: width }, (_, i) => ({ header: (header?.[i] ?? '').trim() || `Column ${i + 1}` }));
  const numeric = Array.from({ length: width }, (_, i) => body.length > 0 && body.every((r) => (r[i] ?? '').trim() === '' || NUMBER.test((r[i] ?? '').trim())));
  const out = body.map((r) => Array.from({ length: width }, (_, i) => {
    const value = (r[i] ?? '').trim();
    return numeric[i] && value !== '' ? Number(value) : (r[i] ?? '');
  }));
  const sheet: Sheet = { name: 'Data', columns, rows: out };
  return { ok: true, model: { kind: 'sheet', title, theme: 'plain', sheets: [sheet] } };
}

/** Markdown headings, paragraphs, bullet lists and pipe tables, as one Word report page. Other syntax is kept as text. */
export function markdownToReportModel(md: string, title: string): DocumentModel {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: 'text', text: para.join(' ').trim() });
    if (list.length) blocks.push({ type: 'bullets', items: list });
    para = [];
    list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (!line) flush();
    else if (heading) {
      flush();
      blocks.push({ type: 'heading', text: heading[2]!.replace(/[#*_`]/g, '').trim(), level: heading[1]!.length as 1 | 2 | 3 });
    } else if (bullet) {
      if (para.length) flush();
      list.push(bullet[1]!.trim());
    } else if (line.startsWith('|') && lines[i + 1]?.trim().match(/^\|?\s*:?-{3,}/)) {
      flush();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(splitRow(lines[i++]!.trim()));
      i -= 1;
      blocks.push({ type: 'table', header, rows });
    } else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  const firstHeading = blocks.find((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading');
  const trimmed = blocks.slice(0, MAX_MARKDOWN_BLOCKS);
  return { kind: 'report', title: firstHeading?.text || title, theme: 'editorial', pages: [{ title: firstHeading?.text || title, blocks: trimmed }] };
}

function splitRow(line: string): string[] {
  return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/** Writes the Word report, or the workbook, made from a Markdown or CSV file. */
export async function convertTextFile(file: string, folder: string): Promise<{ ok: true; path: string; name: string; kind: 'docx' | 'xlsx' } | { ok: false; reason: string }> {
  const ext = path.extname(file).toLowerCase();
  const stem = path.basename(file, path.extname(file));
  const text = await readFile(file, 'utf8');
  if (ext === '.md' || ext === '.markdown') {
    const model = markdownToReportModel(text, stem);
    const made = await createDocument(model, folder, safeName(stem));
    if (!made.ok || !made.path || !made.kind) return { ok: false, reason: `the Word file was not made. ${(made.errors ?? []).join('; ')}` };
    return { ok: true, path: made.path, name: path.basename(made.path), kind: 'docx' };
  }
  if (ext === '.csv') {
    const sheet = csvToSheetModel(text, stem);
    if (!sheet.ok) return sheet;
    const made = await createDocument(sheet.model, folder, safeName(stem));
    if (!made.ok || !made.path || !made.kind) return { ok: false, reason: `the workbook was not made. ${(made.errors ?? []).join('; ')}` };
    return { ok: true, path: made.path, name: path.basename(made.path), kind: 'xlsx' };
  }
  return { ok: false, reason: 'only .md and .csv files can be turned into Word or Excel here' };
}

/** Word, PowerPoint or Excel to PDF, through LibreOffice. The PDF sits beside the original under a new name. */
export async function officeToPdf(file: string, folder: string, finder: Finder = findSoffice): Promise<{ ok: true; path: string; name: string; pages?: number } | { ok: false; reason: string }> {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!['docx', 'pptx', 'xlsx', 'docm', 'pptm', 'xlsm'].includes(ext)) return { ok: false, reason: 'only Word, PowerPoint and Excel files can be made into PDF' };
  if (!(await finder())) return { ok: false, reason: 'LibreOffice is not installed, so PDF cannot be made here' };
  const pdf = await renderToPdf(file);
  if (!pdf.ok) return { ok: false, reason: pdf.reason };
  const out = await freshPath(folder, safeName(path.basename(file, path.extname(file))), 'pdf');
  await writeFile(out, pdf.pdf, { flag: 'wx' });
  const pages = (await getDocumentProxy(new Uint8Array(pdf.pdf)).then((doc) => doc.numPages).catch(() => undefined)) ?? undefined;
  return { ok: true, path: out, name: path.basename(out), pages };
}
