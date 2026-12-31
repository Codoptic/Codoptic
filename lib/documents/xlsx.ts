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
// A negative money amount (an overspend) shows a minus sign and turns red, so it is not told by colour alone.
const FORMATS: Record<string, string> = { currency: '"$"#,##0.00;[Red]-"$"#,##0.00', number: '#,##0.##', percent: '0.0%', text: '@' };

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

/** The widest a column gets on its own. Text longer than this wraps onto more lines rather than widening the column. */
const MAX_COLUMN_WIDTH = 45;
/** A formula's result is not known until it is calculated: a placeholder as wide as a large money total. */
const FORMULA_PLACEHOLDER = '$000,000,000.00';

/**
 * The text a cell shows once its number format is applied, so a column is sized to what prints: "$1,234.50" is ten
 * characters, not the eight digits of its value. Text is shown as it is.
 */
export function printedText(value: unknown, format: string | undefined): string {
  if (typeof value === 'object' && value !== null) return FORMULA_PLACEHOLDER;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(value);
    const grouped = (digits: number) => abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (format === 'currency') return `${sign}$${grouped(2)}`;
    if (format === 'percent') return `${sign}${(abs * 100).toFixed(1)}%`;
    if (format === 'number') return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
  return String(value ?? '');
}

/**
 * The sheet with a format for each column of formulas that names none: money when a formula reads a money column of this sheet
 * (quantity times unit cost), else a plain number. Totals under a money column would otherwise print as bare figures.
 */
export function withFormulaFormats(sheet: Sheet): Sheet {
  const isMoney = (i: number) => sheet.columns[i]?.format === 'currency';
  const columns = sheet.columns.map((column, i) => {
    if (column.format) return column;
    const cells = sheet.rows.map((r) => r[i]).filter((c) => c !== undefined && c !== '');
    const formulas = cells.flatMap((c) => (typeof c === 'object' && c !== null ? [c.formula] : []));
    // A column that also holds words is left alone.
    if (formulas.length === 0 || cells.some((c) => typeof c === 'string')) return column;
    const readsMoney = formulas.some((f) => [...f.replace(/'[^']*'![^,)]*|\b\w+![^,)]*/g, '').matchAll(/\$?([A-Z]{1,2})\$?\d+/g)].some((m) => isMoney(columnNumber(m[1]!) - 1)));
    const divides = formulas.some((f) => f.includes('/'));
    return { ...column, format: readsMoney && !divides ? ('currency' as const) : ('number' as const) };
  });
  return { ...sheet, columns };
}

function columnNumber(letters: string): number {
  return [...letters].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0);
}

function writeSheet(wb: ExcelJS.Workbook, given: Sheet, theme: Theme, offsets: Map<string, number>): void {
  const sheet = withFormulaFormats(given);
  const ws = wb.addWorksheet(sheet.name);
  const cols = sheet.columns.length;
  ws.columns = sheet.columns.map((c, i) => {
    // Wide enough for the longest header or printed cell in the column, at the body size, with room for the indent.
    // A person can still widen it. Past the limit the text wraps instead.
    const longest = [c.header, ...sheet.rows.map((r) => printedText(r[i], c.format))].reduce((n, t) => Math.max(n, t.length), 0);
    // The first column also holds the sheet title, which is set larger than the body.
    const titled = i === 0 && sheet.title ? Math.ceil(sheet.title.length * 1.3) : 0;
    return { header: c.header, width: c.width ?? Math.max(12, Math.min(MAX_COLUMN_WIDTH, Math.ceil(longest * 1.3) + 3), Math.min(MAX_COLUMN_WIDTH, titled)) };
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
    // The title is measured on the first column's width, the narrower measure, so its row is taller than it needs and the
    // wrapped title never clips. Merging the title across the columns was tried and dropped: a merged row cannot be inserted
    // into (rowInsert refuses merged cells).
    const titleColumnWidth = Number(ws.getColumn(1).width) || 12;
    // Bold title words break across lines, so a line holds about 2.2 characters per width unit, plus one line of margin.
    const titleLines = Math.max(1, Math.ceil(sheet.title.length / Math.max(8, titleColumnWidth / 2.2)) + 1);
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
    // Text that is wider than its column wraps, and the row grows to the lines it needs, so no word is cut off.
    const lines = row.reduce<number>((n, cell, i) => {
      if (typeof cell !== 'string' || isFigure(i)) return n;
      const width = Number(ws.getColumn(i + 1).width) || 12;
      // A drawn width unit holds about 0.6 characters of body text, so a line holds fewer characters than the width.
      return Math.max(n, Math.ceil(cell.length / Math.max(4, width * 0.6)));
    }, 1);
    r.height = Math.max(20, lines * 14 + 8);
    // A figure is right-aligned so its indent is the right edge gap; text is left-aligned with the same indent.
    r.eachCell((cell, col) => {
      const figure = isFigure(col - 1);
      cell.alignment = { ...(cell.alignment ?? {}), vertical: 'middle', indent: 1, horizontal: figure ? 'right' : 'left', wrapText: !figure };
    });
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
  // A chart sits below the table (addSheetCharts): one clear row, then 16 rows, from column A to F. The print area must
  // reach its bottom row and right column, or the chart prints on a page of its own.
  const chartRows = sheet.chart ? 1 + 16 : 0;
  const printArea = `A1:${columnLetter(sheet.chart ? Math.max(cols, 6) : cols)}${Math.max(1, sheet.rows.length + 1 + offset + chartRows)}`;
  // Every sheet is fitted to one page wide, whatever its size. A scale estimate could leave a column on a page of its own,
  // so it is not used. Fit-to-page must be on for the fit to apply. Long sheets run down onto more pages.
  ws.pageSetup = { ...ws.pageSetup, printArea, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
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
