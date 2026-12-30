/**
 * Changes to an Excel workbook, in place: cell values and formulas, rows appended, inserted and removed, and named
 * blanks. Parts that are not touched (charts, pivot tables, conditional formats, macros, other sheets) are copied as they
 * were. A row is only inserted or removed when nothing in the workbook refers to rows: removing it would otherwise leave
 * formulas, charts and names pointing at the wrong cells, so that is refused with a reason.
 */
import { childElements, escapeXml, findAll, attr, setAttr, textContent, type XmlElement } from '../office/xml';
import { relsOf } from '../office/package';
import { columnNumber, columnLetters } from '../read/xlsx';
import { EditError, type EditSession } from './session';
import type { CellValue, Op } from './ops';
import { shiftElements } from './refs';

export interface XlsxEditResult {
  done: string[];
  notTracked: string[];
  /** True when a formula was set, moved or shifted, so values must be worked out again. */
  formulas: boolean;
}

const WB = 'xl/workbook.xml';
const WB_RELS = 'xl/_rels/workbook.xml.rels';

export function sheetPartOf(session: EditSession, name: string): { path: string; root: XmlElement; name: string } {
  const wb = session.doc(WB);
  if (!wb) throw new EditError('the workbook has no sheets');
  const rels = findAll(session.doc(WB_RELS) ?? wb, 'Relationship');
  const sheet = findAll(wb, 'sheet').find((el) => (attr(el, 'name') ?? '').toLowerCase() === name.toLowerCase());
  if (!sheet) throw new EditError(`There is no sheet called "${name}". Sheets: ${findAll(wb, 'sheet').map((s) => attr(s, 'name')).join(', ')}.`);
  const rid = attr(sheet, 'r:id');
  const rel = rels.find((r) => attr(r, 'Id') === rid);
  const target = attr(rel ?? sheet, 'Target') ?? '';
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const root = session.doc(path);
  if (!root) throw new EditError(`The sheet ${name} could not be read.`);
  session.touch(path);
  return { path, root, name: attr(sheet, 'name') ?? name };
}

function sheetData(root: XmlElement): XmlElement {
  const data = findAll(root, 'sheetData')[0];
  if (!data) throw new EditError('the sheet has no cell data');
  return data;
}

function rowNumber(row: XmlElement): number {
  return parseInt(attr(row, 'r') ?? '0', 10);
}

function ensureRow(data: XmlElement, r: number): XmlElement {
  const rows = childElements(data, 'row');
  const existing = rows.find((row) => rowNumber(row) === r);
  if (existing) return existing;
  const row: XmlElement = { name: 'row', attrs: [['r', String(r)]], children: [], selfClosing: false };
  const after = rows.filter((row2) => rowNumber(row2) < r).pop();
  const first = rows[0];
  if (after) data.children.splice(data.children.indexOf(after) + 1, 0, row);
  else if (first) data.children.splice(data.children.indexOf(first), 0, row);
  else data.children.push(row);
  return row;
}

function ensureCell(row: XmlElement, ref: string): XmlElement {
  const existing = childElements(row, 'c').find((c) => attr(c, 'r') === ref);
  if (existing) return existing;
  const col = columnNumber(/^([A-Z]+)/.exec(ref)![1]!);
  const cell: XmlElement = { name: 'c', attrs: [['r', ref]], children: [], selfClosing: false };
  const cells = childElements(row, 'c');
  const after = cells.filter((c) => columnNumber(/^([A-Z]+)/.exec(attr(c, 'r') ?? 'A')![1]!) < col).pop();
  if (after) row.children.splice(row.children.indexOf(after) + 1, 0, cell);
  else row.children.unshift(cell);
  return cell;
}

function writeValue(cell: XmlElement, value: CellValue): void {
  cell.children = [];
  cell.attrs = cell.attrs.filter(([k]) => k !== 't');
  if (typeof value === 'number') {
    cell.children.push({ name: 'v', attrs: [], children: [{ raw: String(value) }], selfClosing: false });
  } else if (value.startsWith('=')) {
    cell.children.push({ name: 'f', attrs: [], children: [{ raw: escapeXml(value.slice(1)) }], selfClosing: false });
  } else {
    setAttr(cell, 't', 'inlineStr');
    if (!cell.attrs.some(([k]) => k === 't')) cell.attrs.push(['t', 'inlineStr']);
    cell.children.push({ name: 'is', attrs: [], children: [{ name: 't', attrs: value !== value.trim() ? [['xml:space', 'preserve']] : [], children: [{ raw: escapeXml(value) }], selfClosing: false }], selfClosing: false });
  }
}

function removeCalcChain(session: EditSession): void {
  const rels = session.doc(WB_RELS);
  if (rels) {
    const calc = findAll(rels, 'Relationship').find((r) => /calcChain$/.test(attr(r, 'Type') ?? ''));
    if (calc) {
      rels.children.splice(rels.children.indexOf(calc), 1);
      session.touch(WB_RELS);
    }
  }
  if (session.has('xl/calcChain.xml')) session.remove('xl/calcChain.xml');
  const types = session.doc('[Content_Types].xml');
  if (types) {
    types.children = types.children.filter((c) => !('name' in c) || attr(c, 'PartName') !== '/xl/calcChain.xml');
    session.touch('[Content_Types].xml');
  }
}

/** Asks Excel to work out every formula when the file is opened. */
function requestFullCalc(session: EditSession): void {
  const wb = session.doc(WB);
  if (!wb) return;
  const calc = findAll(wb, 'calcPr')[0];
  if (calc) setAttr(calc, 'fullCalcOnLoad', '1');
  else {
    const anchor = findAll(wb, 'definedNames')[0] ?? findAll(wb, 'sheets')[0];
    const el: XmlElement = { name: 'calcPr', attrs: [['fullCalcOnLoad', '1']], children: [], selfClosing: true };
    if (anchor) wb.children.splice(wb.children.indexOf(anchor) + 1, 0, el);
  }
  session.touch(WB);
}

function setCellIn(session: EditSession, sheet: string, ref: string, value: CellValue): boolean {
  const { root, path } = sheetPartOf(session, sheet);
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
  if (!m) throw new EditError(`"${ref}" is not a cell reference like B4.`);
  const r = parseInt(m[2]!, 10);
  const cellRef = `${m[1]!.toUpperCase()}${r}`;
  const row = ensureRow(sheetData(root), r);
  const cell = ensureCell(row, cellRef);
  writeValue(cell, value);
  session.touch(path);
  return typeof value === 'string' && value.startsWith('=');
}

/** True when the workbook refers to rows in some way that a row shift would break. */
/**
 * What stops a row being inserted safely. Formulas, named ranges, charts and drawings are moved; merged cells, conditional
 * formats, validations, shared or array formulas, tables, pivot tables and links are not, so they refuse.
 */
function insertBlocker(session: EditSession, sheetPath: string, root: XmlElement): string | undefined {
  for (const tag of ['mergeCell', 'conditionalFormatting', 'dataValidation']) {
    if (findAll(root, tag).length) return `the sheet has ${tag === 'mergeCell' ? 'merged cells' : tag === 'conditionalFormatting' ? 'conditional formats' : 'data validation'}, which would not move`;
  }
  for (const name of session.entries.keys()) {
    if (/^xl\/(pivotTables|pivotCache|tables)\//.test(name)) return 'the workbook has tables or pivot tables, which would not move';
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const doc = session.doc(name);
    if (doc && findAll(doc, 'f').some((f) => attr(f, 't') === 'shared' || attr(f, 't') === 'array')) return 'the workbook has shared or array formulas, whose references are not moved yet';
  }
  for (const rel of relsOf(pkgShim(session), sheetPath).values()) {
    if (!/\/drawing$/.test(rel.type)) return 'the sheet has comments, links or other parts that point at its rows';
  }
  return undefined;
}

/** Moves the references in every formula, every chart, and the drawing anchors of the sheet, when a row is inserted above them. */
function shiftWorkbookRefs(session: EditSession, sheetName: string, sheetPath: string, from: number): void {
  const names = new Map<string, string>();
  const wb = session.doc(WB);
  if (wb) {
    const rels = relsOf(pkgShim(session), 'xl/workbook.xml');
    for (const el of findAll(wb, 'sheet')) {
      const target = rels.get(attr(el, 'r:id') ?? '')?.target;
      if (target) names.set(target, attr(el, 'name') ?? '');
    }
  }
  // Named ranges, print areas included, are references too: they move with the row.
  const workbook = session.doc(WB);
  if (workbook && shiftElements(workbook, 'definedName', '', sheetName, from, 1)) session.touch(WB);
  for (const name of session.entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
      const doc = session.doc(name);
      if (doc && shiftElements(doc, 'f', names.get(name) ?? '', sheetName, from, 1)) session.touch(name);
    } else if (/^xl\/charts\/chart\d+\.xml$/.test(name)) {
      const doc = session.doc(name);
      if (doc && shiftElements(doc, 'c:f', '', sheetName, from, 1)) session.touch(name);
    }
  }
  for (const rel of relsOf(pkgShim(session), sheetPath).values()) {
    if (!/\/drawing$/.test(rel.type)) continue;
    const doc = session.doc(rel.target);
    if (!doc) continue;
    let changed = false;
    for (const el of findAll(doc, 'xdr:row')) {
      const row = Number(textContent(el));
      if (row >= from - 1) {
        el.children = [{ raw: String(row + 1) }];
        changed = true;
      }
    }
    if (changed) session.touch(rel.target);
  }
  removeCalcChain(session);
  requestFullCalc(session);
}

function rowShiftBlocker(session: EditSession, sheetPath: string, root: XmlElement): string | undefined {
  for (const name of session.entries.keys()) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const doc = session.doc(name);
    if (doc && findAll(doc, 'f').length) return 'the workbook has formulas, so removing or inserting a row would move their references';
  }
  const wb = session.doc(WB);
  if (wb && findAll(wb, 'definedName').length) return 'the workbook has named ranges, which would move';
  for (const tag of ['mergeCell', 'conditionalFormatting', 'dataValidation']) if (findAll(root, tag).length) return `the sheet has ${tag === 'mergeCell' ? 'merged cells' : tag === 'conditionalFormatting' ? 'conditional formats' : 'data validation'}, which would move`;
  if (relsOf(pkgShim(session), sheetPath).size) return 'the sheet has charts, pictures or other drawings, which would move';
  return undefined;
}

/** A minimal view of the package for relationships, built from the session's current parts. */
function pkgShim(session: EditSession) {
  return {
    entries: session.entries,
    xml: (name: string) => session.root(name) && session.doc(name),
    text: (name: string) => session.entries.get(name)?.toString('utf8'),
    has: (name: string) => session.has(name),
    kind: 'xlsx' as const,
    macros: false,
  } as unknown as Parameters<typeof relsOf>[0];
}

function shiftRows(root: XmlElement, from: number, delta: number): void {
  for (const row of childElements(sheetData(root), 'row')) {
    const r = rowNumber(row);
    if (r < from) continue;
    setAttr(row, 'r', String(r + delta));
    for (const c of childElements(row, 'c')) {
      const ref = attr(c, 'r') ?? '';
      setAttr(c, 'r', ref.replace(/\d+$/, String(r + delta)));
    }
  }
}

export function editWorkbook(session: EditSession, ops: Op[]): XlsxEditResult {
  const done: string[] = [];
  const notTracked: string[] = [];
  let formulas = false;
  for (const op of ops) {
    switch (op.op) {
      case 'set_cell': {
        if (setCellIn(session, op.sheet, op.ref, op.value)) formulas = true;
        done.push(`Set ${op.sheet}!${op.ref.toUpperCase()}${typeof op.value === 'string' && op.value.startsWith('=') ? ' to a formula' : ''}.`);
        break;
      }
      case 'add_row': {
        if (op.sheet === undefined) throw new EditError('a row in a workbook needs "sheet".');
        const { root, path } = sheetPartOf(session, op.sheet);
        const data = sheetData(root);
        const last = childElements(data, 'row').reduce((n, row) => Math.max(n, rowNumber(row)), 0);
        const r = op.row ?? last + 1;
        const row = ensureRow(data, r);
        op.values.forEach((value, i) => {
          const cell = ensureCell(row, `${columnLetters(i + 1)}${r}`);
          writeValue(cell, value);
          if (typeof value === 'string' && value.startsWith('=')) formulas = true;
        });
        session.touch(path);
        done.push(`Added row ${r} to ${op.sheet}.`);
        break;
      }
      case 'insert_row': {
        const { root, path, name } = sheetPartOf(session, op.sheet);
        const blocker = insertBlocker(session, path, root);
        if (blocker) throw new EditError(`Row ${op.row} was not inserted: ${blocker}. Add the row at the end with add_row, or change the cells with set_cell.`);
        // Formulas, chart references and drawing positions move with the row first, then the cells of the sheet do.
        shiftWorkbookRefs(session, name, path, op.row);
        shiftRows(root, op.row, 1);
        const data = sheetData(root);
        const row: XmlElement = { name: 'row', attrs: [['r', String(op.row)]], children: [], selfClosing: false };
        const after = childElements(data, 'row').filter((x) => rowNumber(x) < op.row).pop();
        data.children.splice(after ? data.children.indexOf(after) + 1 : 0, 0, row);
        (op.values ?? []).forEach((value, i) => writeValue(ensureCell(row, `${columnLetters(i + 1)}${op.row}`), value));
        session.touch(path);
        done.push(`Inserted row ${op.row} in ${op.sheet}.`);
        break;
      }
      case 'delete_row': {
        if (op.sheet === undefined || op.row === undefined) throw new EditError('deleting a row in a workbook needs "sheet" and "row".');
        const { root, path } = sheetPartOf(session, op.sheet);
        const blocker = rowShiftBlocker(session, path, root);
        if (blocker) throw new EditError(`Row ${op.row} was not removed: ${blocker}. Clear its cells with set_cell instead.`);
        const data = sheetData(root);
        const row = childElements(data, 'row').find((x) => rowNumber(x) === op.row);
        if (row) data.children.splice(data.children.indexOf(row), 1);
        shiftRows(root, op.row + 1, -1);
        session.touch(path);
        done.push(`Removed row ${op.row} from ${op.sheet}.`);
        break;
      }
      case 'fill': {
        // Shared strings and inline strings are the only places a blank can sit in a workbook.
        const sst = session.doc('xl/sharedStrings.xml');
        if (sst) {
          for (const si of childElements(sst, 'si')) {
            const text = findAll(si, 't').map(textContent).join('');
            const next = fillText(text, op.values);
            if (next !== text) {
              const first = findAll(si, 't')[0]!;
              for (const t of findAll(si, 't').slice(1)) t.children = [];
              first.children = [{ raw: escapeXml(next) }];
              setAttr(first, 'xml:space', 'preserve');
            }
          }
          session.touch('xl/sharedStrings.xml');
        }
        for (const name of session.entries.keys()) {
          if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
          const doc = session.doc(name);
          if (!doc) continue;
          for (const c of findAll(doc, 'c')) {
            const is = childElements(c, 'is')[0];
            if (!is) continue;
            const text = findAll(is, 't').map(textContent).join('');
            const next = fillText(text, op.values);
            if (next !== text) {
              findAll(is, 't')[0]!.children = [{ raw: escapeXml(next) }];
              session.touch(name);
            }
          }
        }
        done.push(`Filled ${Object.keys(op.values).length} blank(s).`);
        break;
      }
      default:
        throw new EditError(`${op.op} does not apply to a workbook.`);
    }
  }
  if (formulas) {
    removeCalcChain(session);
    requestFullCalc(session);
  }
  return { done, notTracked, formulas };
}

function fillText(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [key, value] of Object.entries(values)) out = out.split(`{{${key}}}`).join(value);
  return out;
}
