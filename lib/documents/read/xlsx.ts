/**
 * Reads an Excel workbook without loading its whole grid into the reply. The first call lists every sheet with its size,
 * formulas, charts and defined names, and shows the first rows. A `sheet` and `range` ask for exact cells, capped at
 * RANGE_CELL_LIMIT so a large workbook does not fill the model's context. Values are the cached results in the file;
 * recalculation is a separate step (see recalculate.ts).
 */
import type { OpenedPackage } from '../office/package';
import { relsOf } from '../office/package';
import { attr, childElements, findAll, textContent, type XmlElement } from '../office/xml';
import { chartSummary } from './pptx';

export const SAMPLE_ROWS = 20;
export const SAMPLE_COLUMNS = 12;
export const RANGE_CELL_LIMIT = 400;

export interface SheetCell {
  ref: string;
  row: number;
  col: number;
  value: string;
  formula?: string;
  type?: string;
}

export function columnNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function columnLetters(n: number): string {
  let s = '';
  let v = n;
  while (v > 0) {
    const m = (v - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    v = Math.floor((v - 1) / 26);
  }
  return s;
}

export function parseRange(range: string): { r1: number; c1: number; r2: number; c2: number } | undefined {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(range.trim());
  if (!m) return undefined;
  const c1 = columnNumber(m[1]!);
  const r1 = parseInt(m[2]!, 10);
  const c2 = m[3] ? columnNumber(m[3]) : c1;
  const r2 = m[4] ? parseInt(m[4], 10) : r1;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}

export function sharedStrings(pkg: OpenedPackage): string[] {
  const root = pkg.xml('xl/sharedStrings.xml');
  if (!root) return [];
  return findAll(root, 'si').map((si) => findAll(si, 't').map(textContent).join(''));
}

export interface SheetInfo {
  name: string;
  path: string;
  hidden: boolean;
}

export function sheetList(pkg: OpenedPackage): SheetInfo[] {
  const wb = pkg.xml('xl/workbook.xml');
  if (!wb) return [];
  const rels = relsOf(pkg, 'xl/workbook.xml');
  return findAll(wb, 'sheet').map((el) => {
    const rel = rels.get(attr(el, 'r:id') ?? '');
    return { name: attr(el, 'name') ?? 'Sheet', path: rel?.target ?? '', hidden: attr(el, 'state') === 'hidden' || attr(el, 'state') === 'veryHidden' };
  });
}

/** The cells of one sheet part, with cached values and formulas. Empty cells are left out. */
export function sheetCells(sheet: XmlElement, strings: string[]): SheetCell[] {
  const out: SheetCell[] = [];
  for (const row of findAll(sheet, 'row')) {
    for (const c of childElements(row, 'c')) {
      const ref = attr(c, 'r') ?? '';
      const m = /^([A-Z]+)(\d+)$/.exec(ref);
      if (!m) continue;
      const type = attr(c, 't');
      const f = childElements(c, 'f')[0];
      const v = childElements(c, 'v')[0];
      const is = childElements(c, 'is')[0];
      let value = '';
      if (type === 's' && v) value = strings[parseInt(textContent(v), 10)] ?? '';
      else if (type === 'inlineStr' && is) value = findAll(is, 't').map(textContent).join('');
      else if (v) value = textContent(v);
      const formula = f ? textContent(f) || (attr(f, 't') === 'shared' ? '[shared formula]' : '') : '';
      if (!value && !formula) continue;
      out.push({ ref, row: parseInt(m[2]!, 10), col: columnNumber(m[1]!), value, formula: formula || undefined, type });
    }
  }
  return out;
}

/** A formula with no stored result has not been calculated yet; the recalculation step fills it in. */
function cellLine(cell: SheetCell): string {
  if (!cell.formula) return `${cell.ref}=${cell.value}`;
  const formula = `[=${cell.formula.replace(/^=/, '')}]`;
  return cell.value ? `${cell.ref}=${cell.value} ${formula}` : `${cell.ref} ${formula} (no stored value yet)`;
}

export function sheetChartsOf(pkg: OpenedPackage, sheetPath: string): string[] {
  const drawing = [...relsOf(pkg, sheetPath).values()].find((r) => /\/drawing$/.test(r.type));
  if (!drawing) return [];
  const out: string[] = [];
  for (const rel of relsOf(pkg, drawing.target).values()) {
    if (!/\/chart$/.test(rel.type)) continue;
    const part = pkg.xml(rel.target);
    out.push(part ? chartSummary(part) : '[chart] its data could not be read');
  }
  return out;
}

function groupRows(cells: SheetCell[]): SheetCell[][] {
  const byRow = new Map<number, SheetCell[]>();
  for (const c of cells) byRow.set(c.row, [...(byRow.get(c.row) ?? []), c]);
  return [...byRow.keys()].sort((a, b) => a - b).map((r) => byRow.get(r)!.sort((a, b) => a.col - b.col));
}

export function readWorkbook(pkg: OpenedPackage, req: { sheet?: string; range?: string } = {}): { text: string; sheets: number } | { error: string } {
  const sheets = sheetList(pkg);
  const wb = pkg.xml('xl/workbook.xml');
  const strings = sharedStrings(pkg);
  const names = wb ? findAll(wb, 'definedName').map((n) => `${attr(n, 'name')} = ${textContent(n)}`) : [];
  const macroNote = pkg.macros ? 'This workbook has macros. They are not run.' : '';

  if (req.sheet || req.range) {
    const wanted = (req.sheet ?? sheets[0]?.name ?? '').toLowerCase();
    const sheet = sheets.find((s) => s.name.toLowerCase() === wanted);
    if (!sheet) return { error: `No sheet called "${req.sheet ?? ''}". Sheets: ${sheets.map((s) => s.name).join(', ')}.` };
    const part = pkg.xml(sheet.path);
    if (!part) return { error: `The sheet ${sheet.name} could not be read.` };
    const range = req.range ? parseRange(req.range) : undefined;
    if (req.range && !range) return { error: `The range "${req.range}" is not valid. Use something like B2:F40.` };
    const cells = sheetCells(part, strings);
    const within = range ? cells.filter((c) => c.row >= range.r1 && c.row <= range.r2 && c.col >= range.c1 && c.col <= range.c2) : cells;
    const area = range ? (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) : Infinity;
    if (area > RANGE_CELL_LIMIT) return { error: `That range has ${area} cells; ask for at most ${RANGE_CELL_LIMIT} at a time.` };
    if (within.length > RANGE_CELL_LIMIT) return { error: `That range has ${within.length} filled cells; ask for at most ${RANGE_CELL_LIMIT} at a time.` };
    const lines = groupRows(within).map((row) => row.map(cellLine).join(' | '));
    return { text: [`# Sheet "${sheet.name}"${req.range ? `, ${req.range.toUpperCase()}` : ''}`, ...(lines.length ? lines : ['(no values in this range)'])].join('\n'), sheets: sheets.length };
  }

  const lines: string[] = [`# ${sheets.length} sheet${sheets.length === 1 ? '' : 's'}`];
  for (const sheet of sheets) {
    const part = pkg.xml(sheet.path);
    if (!part) {
      lines.push(`- "${sheet.name}": could not be read`);
      continue;
    }
    const cells = sheetCells(part, strings);
    const rowsUsed = new Set(cells.map((c) => c.row)).size;
    const maxCol = cells.reduce((n, c) => Math.max(n, c.col), 0);
    const maxRow = cells.reduce((n, c) => Math.max(n, c.row), 0);
    const formulas = cells.filter((c) => c.formula).length;
    const charts = sheetChartsOf(pkg, sheet.path);
    const dim = findAll(part, 'dimension')[0];
    lines.push(`- "${sheet.name}"${sheet.hidden ? ' (hidden)' : ''}: ${rowsUsed} filled rows, up to column ${columnLetters(maxCol || 1)}, last row ${maxRow}${dim ? `, used range ${attr(dim, 'ref')}` : ''}; ${formulas} formulas${charts.length ? `; ${charts.length} chart${charts.length === 1 ? '' : 's'}` : ''}`);
    for (const chart of charts) lines.push(`  ${chart}`);
  }
  if (names.length) lines.push(`# Names: ${names.join('; ')}`);
  const first = sheets.find((s) => !s.hidden) ?? sheets[0];
  const firstPart = first ? pkg.xml(first.path) : undefined;
  if (first && firstPart) {
    const cells = sheetCells(firstPart, strings).filter((c) => c.row <= SAMPLE_ROWS && c.col <= SAMPLE_COLUMNS);
    lines.push(`# First rows of "${first.name}" (rows 1-${SAMPLE_ROWS}, columns A-${columnLetters(SAMPLE_COLUMNS)})`);
    lines.push(...groupRows(cells).map((row) => row.map(cellLine).join(' | ')));
    lines.push(`Ask for exact cells with sheet and range, for example range "A1:F40" (at most ${RANGE_CELL_LIMIT} cells).`);
  }
  if (macroNote) lines.push(macroNote);
  return { text: lines.join('\n'), sheets: sheets.length };
}
