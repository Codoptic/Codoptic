/**
 * Writes sheets with exceljs: real formulas, number formats per column, a frozen header row, a print area.
 * exceljs does not calculate. The workbook is set to recalculate fully when Excel or LibreOffice opens it, so a
 * formula error shows there; the engine's own check only looks at formula syntax.
 */
import ExcelJS from 'exceljs';
import type { DocumentModel, Sheet } from './model';
import { themeFor, type Theme } from './themes';
import { addSheetCharts } from './xlsxChart';

const hex = (c: string): string => c.replace('#', '');
/** The line on a sheet that has shaded cells, written under its title. */
const SHADED_NOTE = 'Shaded cells are for you to fill in.';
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

/**
 * Moves the rows of a formula down by the title rows of the sheet each reference points at. The model counts rows from
 * each sheet's header, so a reference to a titled sheet moves down one row. Function names are not references.
 */
export function shiftFormula(formula: string, ownOffset: number, offsets: Map<string, number>): string {
  const cell = '\\$?[A-Z]{1,3}\\$?\\d+';
  const ref = new RegExp(`((?:'[^']+'|[A-Za-z_][A-Za-z0-9_]*)!)?(?<![A-Za-z0-9_$])(${cell})(?::(${cell}))?(?![\\d(])`, 'g');
  return formula.replace(ref, (_m, sheetPart: string | undefined, first: string, second: string | undefined) => {
    const name = sheetPart ? sheetPart.slice(0, -1).replace(/^'|'$/g, '') : undefined;
    const offset = name !== undefined ? (offsets.get(name) ?? 0) : ownOffset;
    const moved = (c: string) => c.replace(/(\$?[A-Z]{1,3}\$?)(\d+)/, (_x, col: string, row: string) => `${col}${Number(row) + offset}`);
    return `${sheetPart ?? ''}${moved(first)}${second ? `:${moved(second)}` : ''}`;
  });
}

function writeSheet(wb: ExcelJS.Workbook, sheet: Sheet, theme: Theme, offsets: Map<string, number>): void {
  const ws = wb.addWorksheet(sheet.name);
  const cols = sheet.columns.length;
  ws.columns = sheet.columns.map((c, i) => {
    // Wide enough for the longest header or cell in the column, at the body size; a person can still widen it.
    const longest = [c.header, ...sheet.rows.map((r) => (typeof r[i] === 'object' ? '0000000000' : String(r[i] ?? '')))].reduce((n, t) => Math.max(n, t.length), 0);
    // The first column also holds the sheet title, which is set larger than the body.
    const titled = i === 0 && sheet.title ? Math.ceil(sheet.title.length * 1.3) : 0;
    return { header: c.header, width: c.width ?? Math.max(12, Math.min(48, Math.ceil(longest * 1.25) + 2), Math.min(60, titled)) };
  });
  // A title takes row 1; the header moves to row 2. Formulas in the model count from the header, so they shift down too.
  const offset = sheet.title ? 1 : 0;
  // A cell in a figure column that is empty is for the person to fill in: it is shaded, and the title says so in one line.
  // A total row is never shaded, and a typed figure is never shaded.
  const isTotal = (row: (typeof sheet.rows)[number]) => /^total\b/i.test(String(row[0] ?? ''));
  const isFigure = (i: number) => { const fmt = sheet.columns[i]?.format; return fmt !== undefined && fmt !== 'text'; };
  const tinted = sheet.rows.some((row) => !isTotal(row) && row.some((cell, i) => cell === '' && isFigure(i)));
  if (sheet.title) {
    ws.spliceRows(1, 0, [sheet.title]);
    const titleRow = ws.getRow(1);
    titleRow.font = { name: theme.fonts.heading, bold: true, size: theme.scale.heading, color: { argb: 'FF' + hex(theme.colors.ink) } };
    // The title has its own height and sits in the middle of it, so it does not touch the header row below.
    // A long title wraps onto a second line, so its row is taller; the header row repeats on every printed page.
    // Bold title text is about one and a half to two times the width of the column's digits, so a title wraps to more lines
    // than its character count suggests. The row is sized to the lines it will wrap onto, so no line is clipped.
    const titleColumnWidth = Number(ws.getColumn(1).width) || 12;
    const titleLines = Math.max(1, Math.ceil(sheet.title.length / Math.max(8, titleColumnWidth / 1.9)));
    // The shaded-cells note sits under the title in the same cell, so it takes a line of the row too.
    titleRow.height = Math.max(34, (titleLines + (tinted ? 1 : 0)) * 24 + 12);
    titleRow.getCell(1).alignment = { vertical: 'middle', wrapText: true };
    if (tinted) {
      titleRow.getCell(1).value = { richText: [
        { text: sheet.title, font: { ...titleRow.font } },
        { text: `\n${SHADED_NOTE}`, font: { name: theme.fonts.body, italic: true, size: theme.scale.body - 2, color: { argb: 'FF' + hex(theme.colors.muted) } } },
      ] };
    }
  }
  // Printed one page wide, landscape, so no column breaks onto a page of its own, and the header row repeats on each page.
  ws.pageSetup.printTitlesRow = `${1 + offset}:${1 + offset}`;
  const shift = (formula: string) => shiftFormula(formula, offset, offsets);
  const header = ws.getRow(1 + offset);
  header.font = { name: theme.fonts.body, bold: true, size: theme.scale.body - 2, color: { argb: 'FF' + hex(theme.colors.onAccent) } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex(theme.colors.accent) } };
  // The header row stands a little taller, with its text centred and an indent, so it does not press on the title or the edges.
  header.height = 24;
  header.eachCell((cell) => { cell.alignment = { ...(cell.alignment ?? {}), vertical: 'middle', indent: 1 }; });
  // A header over a figure column sits right, like the figures under it.
  sheet.columns.forEach((c, i) => {
    if (c.format && c.format !== 'text') header.getCell(i + 1).alignment = { ...header.getCell(i + 1).alignment, horizontal: 'right' };
  });
  // A total row is the one named Total: bold, with a line above it.
  const INPUT_FILL = 'FFFFF2CC';
  sheet.rows.forEach((row) => {
    const total = isTotal(row);
    const r = ws.addRow(
      row.map((cell) => (typeof cell === 'object' ? { formula: shift(cell.formula.replace(/^=/, '')) } : cell)),
    );
    r.font = { name: theme.fonts.body, size: theme.scale.body - 2, bold: total, color: { argb: 'FF' + hex(theme.colors.ink) } };
    // Body text sits in the middle of its row and is indented from the cell edges, so it does not press on them.
    r.height = 20;
    // A figure is right-aligned so its indent is the right edge gap; text is left-aligned with the same indent.
    r.eachCell((cell, col) => { cell.alignment = { ...(cell.alignment ?? {}), vertical: 'middle', indent: 1, horizontal: isFigure(col - 1) ? 'right' : 'left' }; });
    if (total) r.eachCell((cell) => (cell.border = { top: { style: 'thin', color: { argb: 'FF' + hex(theme.colors.ink) } } }));
    // An empty figure cell is for the person to fill in: a pale fill, and the title says so.
    row.forEach((cell, i) => {
      if (cell === '' && isFigure(i) && !total) r.getCell(i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INPUT_FILL } };
    });
  });
  sheet.columns.forEach((c, i) => {
    const fmt = c.format ? FORMATS[c.format] : undefined;
    if (!fmt) return;
    ws.getColumn(i + 1).eachCell((cell, rowNumber) => {
      if (rowNumber > 1 + offset) cell.numFmt = fmt;
    });
  });
  if (sheet.freezeHeader !== false) ws.views = [{ state: 'frozen', ySplit: 1 + offset, xSplit: 0 }];
  // Print direction and scale: a narrow sheet is portrait and enlarged to fill the width (up to 160%); a wide one is
  // landscape and fitted to one page wide, so long sheets run down onto more pages. A chart sits below the table.
  const tableIn = ws.columns.reduce((sum, c) => sum + ((Number(c.width) || 12) * 7 + 5) / 96, 0);
  const contentIn = Math.max(tableIn, sheet.chart ? 5.5 : 0);
  const landscape = contentIn > 6.9;
  const available = landscape ? 10.3 : 6.9;
  // A chart sits below the table (addSheetCharts): one clear row, then 16 rows, from column A to F. The print area must
  // reach its bottom row and right column, or the chart prints on a page of its own.
  const chartRows = sheet.chart ? 1 + 16 : 0;
  const printArea = `A1:${columnLetter(sheet.chart ? Math.max(cols, 6) : cols)}${Math.max(1, sheet.rows.length + 1 + offset + chartRows)}`;
  // The scale branch needs room to spare: a column can print wider than its estimate, so it is used only when the
  // enlarged table still fits. Anything else is fitted to one page wide, which never splits a column.
  if (contentIn * 1.15 <= available) {
    ws.pageSetup = { ...ws.pageSetup, printArea, orientation: landscape ? 'landscape' : 'portrait', scale: Math.min(160, Math.floor((available / (contentIn * 1.15)) * 100)), fitToPage: false };
  } else {
    // Fit-to-page must be on for the fit to apply: without it a viewer splits the columns onto pages of their own.
    ws.pageSetup = { ...ws.pageSetup, printArea, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  }
}

export async function writeSheetBook(doc: DocumentModel): Promise<Buffer> {
  const theme = themeFor(doc.theme);
  const wb = new ExcelJS.Workbook();
  wb.creator = doc.author ?? 'Codoptic';
  wb.title = doc.title;
  wb.calcProperties = { fullCalcOnLoad: true };
  const offsets = new Map((doc.sheets ?? []).map((s) => [s.name, s.title ? 1 : 0] as const));
  for (const sheet of doc.sheets ?? []) writeSheet(wb, sheet, theme, offsets);
  const out = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  // Charts are added to the finished package, from the sheet's own cells.
  return addSheetCharts(out, doc);
}
