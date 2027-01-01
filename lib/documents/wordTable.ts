/**
 * Tables for Word. A figure or a date never wraps: its column is as wide as its longest entry needs, and the text
 * column gives up the rest. Summary rows (subtotal, tax) sit quiet above a total with a rule. A plain table has no
 * fill or grid and carries a block of details, such as sender and recipient side by side.
 */
import { AlignmentType, BorderStyle, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType } from 'docx';
import type { Block, Align } from './model';
import type { Theme } from './themes';

type TableBlock = Extract<Block, { type: 'table' }>;

const hexOf = (c: string): string => c.replace('#', '');

/** A figure: a number with its signs, separators, units or percentage, such as "$7,200.00", "(12)" or "15%". */
export const isFigure = (text: string): boolean => /^[-+(]?[$€£]?\d[\d,. ]*%?\)?$/.test(text.trim());
/** A date in words or in figures, such as "19 January 2027", "January 19, 2027" or "19/01/2027". */
const isDate = (text: string): boolean => /^\d{1,2} [A-Za-z]+ \d{4}$/.test(text.trim()) || /^[A-Za-z]+ \d{1,2},? \d{4}$/.test(text.trim()) || /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(text.trim());
/** A value that must stay on one line. */
const noWrap = (text: string): boolean => isFigure(text) || isDate(text);

/** Twips for one character at one point size: an average Arial glyph is about 0.56 of a point size, with a little room. */
const charTwips = (pt: number): number => pt * 11.5;
/** Left and right cell padding together, in twips: a text column has 140 + 140, a figure column 140 + 220. */
const PAD = 280;
const FIGURE_PAD = 360;

/**
 * The width of each column in twips, adding up to `total`. A figure or date column is as wide as its longest entry or
 * heading; the other columns share the rest in proportion to their text, and none is narrower than its longest word.
 */
export function columnTwips(header: string[], rows: (string | number)[][], total: number, pt: number): { widths: number[]; fixed: boolean[] } {
  const per = charTwips(pt);
  const fixed: boolean[] = [];
  const natural: number[] = [];
  const minimum: number[] = [];
  const weight: number[] = [];
  header.forEach((h, i) => {
    const values = rows.map((r) => String(r[i] ?? '')).filter((v) => v.trim() !== '');
    const isFixed = values.length > 0 && values.every(noWrap);
    fixed.push(isFixed);
    const longest = Math.max(String(h).length * 1.08, ...values.map((v) => v.length));
    const longestWord = Math.max(...[String(h), ...values].flatMap((v) => v.split(/\s+/)).map((w) => w.length), 1);
    const pad = isFixed ? FIGURE_PAD : PAD;
    natural.push(Math.ceil(longest * per + pad));
    minimum.push(Math.ceil(longestWord * per + pad));
    weight.push(Math.min(longest, 70));
  });
  const widths = natural.map((n, i) => (fixed[i] ? n : minimum[i]!));
  const fixedSum = widths.reduce((sum, w, i) => sum + (fixed[i] ? w : 0), 0);
  const textIdx = fixed.map((f, i) => (f ? -1 : i)).filter((i) => i >= 0);
  const room = total - fixedSum - textIdx.reduce((sum, i) => sum + widths[i]!, 0);
  if (textIdx.length === 0) {
    // Only figure columns: the spare room goes to them in proportion to their width.
    const spare = total - fixedSum;
    const scale = fixedSum > 0 ? spare / fixedSum : 0;
    const out = widths.map((w, i) => (fixed[i] ? Math.floor(w * scale) : 0));
    out[out.length - 1]! += total - out.reduce((a, b) => a + b, 0);
    return { widths: out, fixed };
  }
  const sumWeight = textIdx.reduce((sum, i) => sum + weight[i]!, 0) || 1;
  for (const i of textIdx) widths[i] = Math.max(minimum[i]!, widths[i]! + Math.floor(Math.max(room, 0) * (weight[i]! / sumWeight)));
  // Rounding and any shortfall go to the widest text column, so the table is exactly the page's width.
  const sum = widths.reduce((a, b) => a + b, 0);
  const widest = textIdx.reduce((best, i) => (widths[i]! > widths[best]! ? i : best), textIdx[0]!);
  widths[widest] = widths[widest]! + (total - sum);
  return { widths, fixed };
}

/** A cell's text: one paragraph per line, so a name and an address sit on their own lines. */
function cellParagraphs(text: string, theme: Theme, opts: { bold: boolean; color: string; size: number; align: (typeof AlignmentType)[keyof typeof AlignmentType] }): Paragraph[] {
  return text.split('\n').map((line) => new Paragraph({
    alignment: opts.align,
    spacing: { after: 0 },
    children: [new TextRun({ text: line, font: theme.fonts.body, size: opts.size * 2, bold: opts.bold, color: hexOf(opts.color) })],
  }));
}

const ALIGN: Record<Align, (typeof AlignmentType)[keyof typeof AlignmentType]> = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT };

/** Column widths from shares of the width, in twips, adding up to `total`. */
export function shareTwips(shares: number[], total: number): number[] {
  const sum = shares.reduce((a, b) => a + b, 0);
  const out = shares.map((s) => Math.floor((s / sum) * total));
  out[out.length - 1]! += total - out.reduce((a, b) => a + b, 0);
  return out;
}

/** Builds a table for Word, with the widths from `columnTwips`. The page's text width is `totalTwips`. */
export function wordTable(block: TableBlock, theme: Theme, totalTwips: number): Table {
  const pt = theme.scale.body - 0.5;
  const plain = block.plain === true;
  const summary = Math.max(0, Math.min(block.summaryRows ?? 0, block.rows.length));
  const own = block.look;
  const sharedWidths = own?.widths && own.widths.length === block.header.length && own.widths.every((w) => w > 0) ? own.widths : undefined;
  const columns = columnTwips(block.header, block.rows, totalTwips, pt);
  const widths = sharedWidths ? shareTwips(sharedWidths, totalTwips) : columns.widths;
  const fixed = columns.fixed;
  // A design's own table: its header fill and ink (no fill when it has none), and its rule colour. Otherwise the theme's.
  const headFill = own ? own.headFill : theme.colors.accent;
  const headInk = own ? own.headInk ?? theme.colors.ink : theme.colors.onAccent;
  const rule = { style: BorderStyle.SINGLE, size: 4, color: hexOf(own?.rule ?? theme.colors.rule) };
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  // A design's row padding (CSS pixels, 15 twips each) replaces the writer's own top and bottom cell padding.
  const rowPadTwips = own?.rowPad !== undefined ? Math.round(own.rowPad * 15) : undefined;
  const strong = { style: BorderStyle.SINGLE, size: 8, color: hexOf(theme.colors.ink) };
  // A heading sits right only over a column of figures, so a date column keeps its heading and values on the left.
  const figureColumn = block.header.map((_, i) => {
    const values = block.rows.map((r) => String(r[i] ?? '')).filter((v) => v.trim() !== '');
    return fixed[i] === true && values.length > 0 && values.every(isFigure);
  });
  const alignFor = (i: number, text: string, header: boolean) => {
    const set = own?.align?.[i];
    if (set) return ALIGN[set];
    return fixed[i] && (header ? figureColumn[i] : isFigure(text)) ? AlignmentType.RIGHT : AlignmentType.LEFT;
  };
  const cell = (text: string, column: number, opts: { header?: boolean; quiet?: boolean; total?: boolean }) => {
    const header = opts.header === true;
    return new TableCell({
      width: { size: widths[column]!, type: WidthType.DXA },
      shading: header && !plain && headFill ? { type: ShadingType.CLEAR, color: 'auto', fill: hexOf(headFill) } : undefined,
      borders: opts.total ? { top: strong, bottom: none, left: none, right: none } : undefined,
      margins: { top: rowPadTwips ?? (plain ? 40 : 80), bottom: rowPadTwips ?? (plain ? 40 : 80), left: plain ? 0 : 140, right: plain ? 200 : fixed[column] ? 220 : 140 },
      children: cellParagraphs(text, theme, {
        bold: header || opts.total === true,
        color: header && !plain ? headInk : opts.quiet ? theme.colors.muted : theme.colors.ink,
        size: header && plain ? theme.scale.caption : pt,
        align: alignFor(column, text, header),
      }),
    });
  };
  const headerRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: block.header.map((h, i) => cell(h, i, { header: true })),
  });
  const bodyRows = block.rows.map((row, r) => {
    const isSummary = r >= block.rows.length - summary;
    const isTotal = summary > 0 && r === block.rows.length - 1;
    const quiet = isSummary && !isTotal;
    return new TableRow({
      cantSplit: true,
      children: row.map((c, i) => cell(String(c), i, { quiet, total: isTotal })),
    });
  });
  return new Table({
    width: { size: totalTwips, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: widths,
    borders: plain
      ? { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none }
      : own?.rowRules
        // The design draws a rule under each row, and none above the table.
        ? { top: none, bottom: rule, left: none, right: none, insideHorizontal: rule, insideVertical: none }
        : { top: rule, bottom: rule, left: none, right: none, insideHorizontal: rule, insideVertical: none },
    rows: [headerRow, ...bodyRows],
  });
}
