/**
 * Writes sheets with exceljs: real formulas, number formats per column, a frozen header row, a print area.
 * exceljs does not calculate. The workbook is set to recalculate fully when Excel or LibreOffice opens it, so a
 * formula error shows there; the engine's own check only looks at formula syntax.
 */
import ExcelJS from 'exceljs';
import type { DocumentModel, Sheet } from './model';
import { themeFor, type Theme } from './themes';

const hex = (c: string): string => c.replace('#', '');
const FORMATS: Record<string, string> = { currency: '"$"#,##0.00', number: '#,##0.##', percent: '0.0%', text: '@' };

/** Column letters for a 1-based index: 1 is A, 27 is AA. */
export function columnLetter(n: number): string {
  let s = '';
  let v = n;
  while (v > 0) {
    const m = (v - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    v = Math.floor((v - 1) / 26);
  }
  return s;
}

function writeSheet(wb: ExcelJS.Workbook, sheet: Sheet, theme: Theme): void {
  const ws = wb.addWorksheet(sheet.name);
  const cols = sheet.columns.length;
  ws.columns = sheet.columns.map((c, i) => {
    // Wide enough for the longest header or cell in the column, at the body size; a person can still widen it.
    const longest = [c.header, ...sheet.rows.map((r) => (typeof r[i] === 'object' ? '0000000000' : String(r[i] ?? '')))].reduce((n, t) => Math.max(n, t.length), 0);
    return { header: c.header, width: c.width ?? Math.max(12, Math.min(48, Math.ceil(longest * 1.25) + 2)) };
  });
  const header = ws.getRow(1);
  header.font = { name: theme.fonts.body, bold: true, size: theme.scale.body - 2, color: { argb: 'FF' + hex(theme.colors.onAccent) } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex(theme.colors.accent) } };
  // A header over a figure column sits right, like the figures under it.
  sheet.columns.forEach((c, i) => {
    if (c.format && c.format !== 'text') header.getCell(i + 1).alignment = { horizontal: 'right' };
  });
  sheet.rows.forEach((row) => {
    const r = ws.addRow(
      row.map((cell) => (typeof cell === 'object' ? { formula: cell.formula.replace(/^=/, '') } : cell)),
    );
    r.font = { name: theme.fonts.body, size: theme.scale.body - 2, color: { argb: 'FF' + hex(theme.colors.ink) } };
  });
  sheet.columns.forEach((c, i) => {
    const fmt = c.format ? FORMATS[c.format] : undefined;
    if (!fmt) return;
    ws.getColumn(i + 1).eachCell((cell, rowNumber) => {
      if (rowNumber > 1) cell.numFmt = fmt;
    });
  });
  if (sheet.freezeHeader !== false) ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 0 }];
  ws.pageSetup = { ...ws.pageSetup, printArea: `A1:${columnLetter(cols)}${Math.max(1, sheet.rows.length + 1)}` };
}

export async function writeSheetBook(doc: DocumentModel): Promise<Buffer> {
  const theme = themeFor(doc.theme);
  const wb = new ExcelJS.Workbook();
  wb.creator = doc.author ?? 'Codoptic';
  wb.title = doc.title;
  wb.calcProperties = { fullCalcOnLoad: true };
  for (const sheet of doc.sheets ?? []) writeSheet(wb, sheet, theme);
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
