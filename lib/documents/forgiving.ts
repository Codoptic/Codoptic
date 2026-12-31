/**
 * Reads what a small model sends as the names the document schema means. Nothing is invented: a word, column or formula
 * is only renamed or unwrapped. Anything else is left for the validator, which says what is missing.
 */

import type { Block } from './model';
import { flyerRowsAsLines } from './flyerRows';

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * JSON text with its brackets put right: a closer that skips an open bracket closes that one first, a closer with nothing to
 * close is left out, a comma before a closer is dropped, a line break inside words is escaped, and what is still open at the
 * end is closed. A new object that starts where an object's next field should be closes that one first. No word is changed. Undefined when the text stops inside a string, because part of it is missing.
 */
export function repairJson(text: string): string | undefined {
  const open: string[] = [];
  let out = '';
  const dropComma = () => { out = out.replace(/,\s*$/, ''); };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= text.length) return undefined;
      out += text.slice(i, j + 1).replace(/\n/g, '\\n').replace(/\r/g, '').replace(/\t/g, '\\t');
      i = j;
    } else if (ch === '{' || ch === '[') {
      // `{"rows": []}, {"heading"` inside a section: the section was never closed (31 Dec 2026, sent the same way three times).
      if (open.length > 1 && open.at(-1) === '}' && /,\s*$/.test(out)) {
        dropComma();
        out += `${open.pop()}, `;
      }
      open.push(ch === '{' ? '}' : ']');
      out += ch;
    } else if (ch === '}' || ch === ']') {
      if (!open.includes(ch)) continue;
      dropComma();
      while (open.at(-1) !== ch) out += open.pop();
      out += open.pop();
    } else out += ch;
  }
  dropComma();
  return out + open.reverse().join('');
}

/** A document may arrive as its JSON text, sometimes with a bracket missing or one too many. Anything else is returned as it was. */
function unwrapText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    const repaired = repairJson(value);
    if (repaired === undefined) return value;
    try {
      return JSON.parse(repaired) as unknown;
    } catch {
      return value;
    }
  }
}

/** Why a document sent as text could not be read, with the words around the fault, so the next try can put it right. */
export function textFault(value: unknown): string | undefined {
  if (typeof value !== 'string' || typeof unwrapText(value) !== 'string') return undefined;
  if (repairJson(value) === undefined) return 'the document was sent as text and stops in the middle of a sentence. Send it as an object, not as text, and make it shorter';
  let near = '';
  try {
    JSON.parse(value);
  } catch (err) {
    const at = Number(/position (\d+)/.exec(err instanceof Error ? err.message : '')?.[1]);
    if (Number.isFinite(at)) near = ` near: ${value.slice(Math.max(0, at - 60), at + 30).replace(/\s+/g, ' ')}`;
  }
  return `the document was sent as text that is not valid JSON${near}. Send it as an object, not as text`;
}

/** Words that say what kind of paper it is, not what it is about. */
const PAPER_WORDS = new Set(['a', 'an', 'the', 'of', 'for', 'and', 'on', 'to', 'brief', 'report', 'update', 'overview', 'document', 'project', 'community', 'proposal', 'introduction', 'about']);
const aboutWords = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !PAPER_WORDS.has(w)));

/** True when a heading only says the title again: the same words, or the same subject with another word for the paper. */
export function echoes(heading: unknown, title: unknown): boolean {
  if (typeof heading !== 'string' || typeof title !== 'string') return false;
  if (heading.trim().toLowerCase() === title.trim().toLowerCase()) return true;
  const [h, t] = [aboutWords(heading), aboutWords(title)];
  return h.size >= 2 && h.size === t.size && [...h].every((w) => t.has(w));
}

const PARTS: [string, string][] = [['items', 'bullets'], ['rows', 'table'], ['series', 'chart'], ['categories', 'chart'], ['path', 'image'], ['label', 'stat'], ['by', 'quote'], ['text', 'text']];

/** One table row as cells. A row sent as one string is split at bars, or at commas that do not stand inside a number. */
function tableRow(row: unknown, header: unknown[]): unknown {
  let cells: unknown[];
  if (Array.isArray(row)) cells = row;
  else if (isObject(row)) cells = header.map((name) => row[String(name)] ?? '');
  else if (typeof row === 'string') cells = row.split(row.includes('|') ? /\s*\|\s*/ : /\s*,(?!\d{3}(?!\d))\s*/).map((c) => c.trim());
  else return row;
  // Words with a comma in them split into too many cells: the extra ones belong to the last.
  if (typeof row === 'string' && header.length > 0 && cells.length > header.length) cells = [...cells.slice(0, header.length - 1), cells.slice(header.length - 1).join(', ')];
  return cells.length < header.length ? [...cells, ...Array<string>(header.length - cells.length).fill('')] : cells;
}

/** `content` is the words of a block, the name the schema calls `text`. A plain string is a text block, and a block with no type is known by its fields. */
function forgiveBlock(sent: unknown): unknown {
  if (typeof sent === 'string') return { type: 'text', text: sent };
  if (!isObject(sent)) return sent;
  const block: Loose = { ...sent };
  if (block.text === undefined && typeof block.content === 'string') {
    block.text = block.content;
    delete block.content;
  }
  if (typeof block.type !== 'string') {
    const known = PARTS.find(([field]) => block[field] !== undefined);
    if (known) block.type = known[1];
  }
  if (block.type === 'bullets' && !Array.isArray(block.items)) {
    const words = typeof block.items === 'string' ? block.items : typeof block.text === 'string' ? block.text : undefined;
    if (words !== undefined) {
      block.items = words.split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
      delete block.text;
    }
  }
  if (block.type === 'table' && Array.isArray(block.header) && Array.isArray(block.rows)) {
    const header = block.header;
    block.rows = block.rows.map((row) => tableRow(row, header));
  }
  return block;
}

/** Words in a text block written as a list ("Activities:\n• Tours\n• Morning tea") become the words and a real list. */
function listsInText(block: unknown): unknown[] {
  if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') return [block];
  const mark = /^\s*[-*•]\s+/;
  const lines = block.text.split('\n');
  if (lines.filter((line) => mark.test(line)).length < 2) return [block];
  const out: Loose[] = [];
  for (const line of lines.filter((l) => l.trim())) {
    const last = out.at(-1);
    if (mark.test(line)) {
      if (last?.type === 'bullets') (last.items as string[]).push(line.replace(mark, '').trim());
      else out.push({ type: 'bullets', items: [line.replace(mark, '').trim()] });
    } else if (last?.type === 'text') last.text = `${String(last.text)}\n${line}`;
    else out.push({ ...block, text: line });
  }
  return out;
}

export function forgivePage(page: unknown, kind?: unknown): unknown {
  if (!isObject(page) || !Array.isArray(page.blocks)) return page;
  // A bare number is the place of a block in the list, not a block.
  let blocks = page.blocks.filter((block) => typeof block !== 'number').map(forgiveBlock).flatMap(listsInText);
  // The page title is already drawn as the page's heading, so a first heading with the same words is dropped.
  const first = blocks[0];
  if (isObject(first) && first.type === 'heading' && echoes(first.text, page.title)) {
    blocks = blocks.slice(1);
  }
  // A heading followed at once by another of its own level has nothing under it, so it is left out. On a flyer such a line is the
  // date or the place itself, and anywhere a number in it is a fact: those stay, as words (a real flyer lost its date, 31 Dec 2026).
  const level = (b: unknown) => (isObject(b) && b.type === 'heading' ? Number(b.level ?? 2) : undefined);
  blocks = blocks.flatMap((b, i) => {
    if (level(b) === undefined || level(b) !== level(blocks[i + 1])) return [b];
    const text = isObject(b) && typeof b.text === 'string' ? b.text.trim() : '';
    return text && (kind === 'poster' || /\d/.test(text)) && !echoes(text, page.title) ? [{ type: 'text', text }] : [];
  });
  if (kind !== 'poster') return { ...page, blocks };
  // The calendar emoji is drawn with a date of its own (17 July), which on a flyer reads as a second, wrong date.
  blocks = blocks.map((b) => (isObject(b) && typeof b.text === 'string' ? { ...b, text: b.text.replace(/[\u{1F4C5}\u{1F4C6}\u{1F5D3}]\uFE0F?\s*/gu, '') } : b));
  // A flyer's date, time and place rows are set as lines under the title, the way a short date line is.
  return { ...page, blocks: flyerRowsAsLines(blocks as Block[]) };
}

/** Codes that look like numbers: a phone number, a postcode or an order number is never turned into one. */
const CODE_COLUMN = /phone|mobile|post ?code|zip|\b(?:id|ref|code|abn|acn|sku|account)\b|number$|\bno\.?$/i;
const FORMULA_WORDS = /^(?:SUM|AVERAGE|MIN|MAX|COUNT|COUNTA|ROUND|PRODUCT|IF|SUMIF|SUMPRODUCT)\(.*\)$/i;
const AMOUNT = /^(-|\()?\s*([$£€])?\s*(-?\d{1,3}(?:,\d{3})+|-?\d+)(\.\d+)?\s*(%)?\)?$/;

/**
 * A formula is written without its leading equals sign, and an amount written as words ("$7,200", "6%") becomes the number it is:
 * kept as words, a total under it adds up to nothing (31 Dec 2026, a real budget).
 */
function forgiveCell(cell: unknown, header = ''): unknown {
  if (isObject(cell) && typeof cell.formula === 'string' && cell.formula.startsWith('=')) return { ...cell, formula: cell.formula.slice(1) };
  if (typeof cell !== 'string') return cell;
  const words = cell.trim();
  if (/^=./.test(words)) return { formula: words.slice(1) };
  if (FORMULA_WORDS.test(words)) return { formula: words };
  const amount = AMOUNT.exec(words);
  if (!amount || CODE_COLUMN.test(header)) return cell;
  const [, minus, sign, whole, part = '', percent] = amount;
  if (!sign && !percent && /^-?0\d/.test(whole!)) return cell;
  if (minus === '(' && !words.endsWith(')')) return cell;
  const n = Number(whole!.replace(/,/g, '') + part) * (minus ? -1 : 1);
  return percent ? Number((n / 100).toPrecision(12)) : n;
}

/** The sign a column's amounts are written with, read before they become numbers. */
function signOf(values: unknown[]): string | undefined {
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const m = AMOUNT.exec(v.trim());
    if (m?.[2] ?? m?.[5]) return m![2] ?? m![5];
  }
  return undefined;
}

/** A format read from the header and the values: money words give currency, percent words or fractions give percent, other numbers give number. */
function inferFormat(header: string, values: unknown[]): string | undefined {
  const numbers = values.filter((v): v is number => typeof v === 'number');
  if (numbers.length === 0) return undefined;
  if (/cost|price|total|amount|budget|spend|fee|pay|\$|£|€|revenue/i.test(header)) return 'currency';
  if (/%|percent|rate|share|ratio/i.test(header)) return 'percent';
  return 'number';
}

/** Cell arithmetic sent without its equals sign, such as B2*C2 or (A2+A3)/2. Only a cell reference and an operator count. */
export const BARE_FORMULA = /^\(?\$?[A-Z]{1,2}\$?\d+\)?(?:\s*[-+*/]\s*\(?\$?[A-Z]{1,2}\$?\d+\)?|\s*[-+*/]\s*\d+(?:\.\d+)?)*$/;
/** Words that make a column an amount. The word "number" alone does not: a unit number or phone number is not arithmetic. */
const AMOUNT_WORDS = /money|currency|total|amount|cost|budget|spend|fee|revenue|\$|£|€/i;
/** Columns whose figures are rates or counts, never summed into a total. */
const UNIT_WORDS = /unit|each|per|price|rate|%|percent|qty|quantity|hours|number/i;
const NUMERIC_TYPES = /^(money|currency|number|percent)$/i;

/** A column letter from its index: 0 is A, 25 is Z, 26 is AA. */
export const columnLetter = (index: number): string => {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

/** A column number from its letters: A is 0, Z is 25, AA is 26. */
const columnIndex = (letters: string): number => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/**
 * Cell arithmetic written without its equals sign becomes a formula when the column is typed as an amount or number, when its
 * header names an amount, or when every cell it refers to in the row holds a number. A text column is never changed.
 */
function bareFormula(cell: unknown, header: string, typed: string, row: unknown[]): unknown {
  if (typeof cell !== 'string' || CODE_COLUMN.test(header)) return undefined;
  const text = cell.trim().toUpperCase();
  if (!BARE_FORMULA.test(text) || !/[-+*/]/.test(text)) return undefined;
  const refs = [...text.matchAll(/([A-Z]{1,2})\$?\d+/g)].map((m) => columnIndex(m[1]!));
  if (refs.length === 0) return undefined;
  const numeric = refs.every((i) => typeof row[i] === 'number' || (isObject(row[i]) && typeof (row[i] as Loose).formula === 'string'));
  const amount = NUMERIC_TYPES.test(typed.trim()) || AMOUNT_WORDS.test(header);
  return amount || numeric ? { formula: text.replace(/\$/g, '') } : undefined;
}

/** Whether a sheet's totals are asked for: a column named total (or marked so), or the title says total. */
function wantsTotal(columns: Loose[], title: string): boolean {
  return columns.some((c) => c.total === true || /total/i.test(String(c.header ?? ''))) || /total/i.test(title);
}

const SUM_TEXT = /SUM\(/i;
const TOTAL_LABEL = /^(grand\s+total|total|sum|subtotal|overall)\b/i;

/**
 * A sheet that asks for a total but has no row that sums it gets a Total row, with =SUM over the data rows of each amount column.
 * Unit prices, rates, counts and percentages are never summed. A sheet that already has a total row, or any SUM formula, is left alone.
 */
function addTotalRow(columns: Loose[], rows: unknown[][], title: string): unknown[][] {
  if (rows.length < 2 || !wantsTotal(columns, title)) return rows;
  const hasTotal = rows.some((r) => typeof r[0] === 'string' && TOTAL_LABEL.test(r[0].trim()));
  const hasSum = rows.some((r) => r.some((c) => (typeof c === 'string' && SUM_TEXT.test(c)) || (isObject(c) && typeof c.formula === 'string' && SUM_TEXT.test(c.formula))));
  if (hasTotal || hasSum) return rows;
  const counted = (i: number) => rows.filter((r) => typeof r[i] === 'number' || isObject(r[i])).length;
  const isAmount = (c: Loose) => !UNIT_WORDS.test(String(c.header ?? '')) && (c.format === 'currency' || AMOUNT_WORDS.test(String(c.header ?? '')) || AMOUNT_WORDS.test(String(c.type ?? '')));
  const named = columns.map((_, i) => i).filter((i) => /total/i.test(String(columns[i]?.header ?? '')) && !UNIT_WORDS.test(String(columns[i]?.header ?? '')) && counted(i) >= 2);
  const money = columns.map((_, i) => i).filter((i) => i > 0 && isAmount(columns[i]!) && counted(i) >= 2);
  const targets = named.length ? named : money;
  if (targets.length === 0) return rows;
  const total: unknown[] = columns.map((_, i) => (i === 0 ? 'Total' : targets.includes(i) ? { formula: `SUM(${columnLetter(i)}2:${columnLetter(i)}${rows.length + 1})` } : ''));
  return [...rows, total];
}

function forgiveSheet(sheet: unknown, index = 0, title = ''): unknown {
  if (!isObject(sheet)) return sheet;
  const out: Loose = { ...sheet };
  if (typeof sheet.name !== 'string' || !sheet.name.trim()) out.name = `Sheet${index + 1}`;
  if (Array.isArray(sheet.columns)) {
    const sent = Array.isArray(sheet.rows) ? (sheet.rows as unknown[]) : [];
    const headers = sheet.columns.map((c) => (typeof c === 'string' ? c : String((isObject(c) && c.header) || '')));
    // A column's kind is its header with its type and format, so a money column is known by either.
    const typed = sheet.columns.map((c) => (isObject(c) ? `${String(c.type ?? '')}${String(c.format ?? '')}` : ''));
    const rows = sent.map((row) => (Array.isArray(row) ? row.map((cell, i) => bareFormula(cell, headers[i] ?? '', typed[i] ?? '', row) ?? forgiveCell(cell, headers[i])) : row));
    out.rows = rows;
    out.columns = sheet.columns.map((c, i) => {
      const col: Loose = typeof c === 'string' ? { header: c } : { ...(c as Loose) };
      const sign = signOf(sent.map((r) => (Array.isArray(r) ? r[i] : undefined)));
      if (!col.format && sign === '$') col.format = 'currency';
      if (!col.format && sign === '%') col.format = 'percent';
      // The sheet writes amounts with a dollar sign only, so another currency is named in the header and never shown as dollars.
      if (sign === '£' || sign === '€') {
        if (!col.format || col.format === 'currency') col.format = 'number';
        if (!String(col.header ?? '').includes(sign)) col.header = `${String(col.header ?? '').trim()} (${sign})`.trim();
      }
      if (!col.format) col.format = inferFormat(String(col.header ?? ''), rows.map((r) => (Array.isArray(r) ? r[i] : undefined)));
      return col;
    });
    out.rows = addTotalRow(out.columns as Loose[], rows as unknown[][], title);
  }
  else if (Array.isArray(sheet.rows)) out.rows = sheet.rows.map((row) => (Array.isArray(row) ? row.map((cell) => forgiveCell(cell)) : row));
  return out;
}

/** About how full a page is, from its text: roughly 46 lines of 90 characters, headings and table rows counted too. */
function pageFill(page: unknown): number {
  if (!isObject(page) || !Array.isArray(page.blocks)) return 0;
  let lines = 0;
  for (const block of page.blocks as Loose[]) {
    if (!isObject(block)) continue;
    const texts = [block.text, ...(Array.isArray(block.items) ? block.items : []), ...(Array.isArray(block.rows) ? block.rows.map((r) => (Array.isArray(r) ? r.join(' ') : r)) : [])];
    for (const t of texts) if (typeof t === 'string') lines += Math.max(1, Math.ceil(t.length / 90)) + (block.type === 'heading' ? 1 : 0.4);
    if (block.type === 'chart' || block.type === 'image') lines += 14;
  }
  return lines / 46;
}

/** A slide's table of one row, a label and its figure, is one big number: as a list it read "Metric: Families on waiting list, Count: 40". */
function oneFigure(block: unknown): unknown {
  if (!isObject(block) || block.type !== 'table' || !Array.isArray(block.rows) || block.rows.length !== 1 || !Array.isArray(block.rows[0]) || block.rows[0].length !== 2) return block;
  const cells = (block.rows[0] as unknown[]).map((c) => String(c ?? '').trim());
  const at = cells.findIndex((c) => AMOUNT.test(c));
  const label = cells[1 - at];
  return at < 0 || !label || AMOUNT.test(label) ? block : { type: 'stat', value: cells[at], label };
}

/**
 * In a Word report a new section starts a new page only when the page before is at least about 60% full; otherwise it flows on.
 * A deck's pages keep the marks the model gave them. A count the person asked for never forces a break: the reply names a shortfall.
 */
function settlePageBreaks(pages: unknown[], kind: unknown): unknown[] {
  if (kind !== 'report') return pages;
  return pages.map((page, i) => {
    if (i === 0 || !isObject(page) || page.newPage !== true) return page;
    if (pageFill(pages[i - 1]) >= 0.6) return page;
    const { newPage: _drop, ...rest } = page;
    return rest;
  });
}

/** A first slide titled with one of these words says nothing about the document, so the document's title is shown instead. */
/** A title that says what the paper is. */
const NAMES_PAPER = /\b(?:flyer|flier|poster|leaflet|handout)\b/i;
const GENERIC_COVER = /^(overview|introduction|title|cover|welcome|agenda)$/i;

/** The first page's leading headings that only repeat the document title (or start with it) are dropped: the title is drawn once. */
function dropTitleEcho(page: unknown, title: unknown): unknown {
  if (!isObject(page) || !Array.isArray(page.blocks) || typeof title !== 'string' || !title.trim()) return page;
  const t = title.trim().toLowerCase();
  let blocks = page.blocks as Loose[];
  while (blocks.length && isObject(blocks[0]) && blocks[0].type === 'heading' && typeof blocks[0].text === 'string' && ((blocks[0].text.trim().toLowerCase().startsWith(t) && !/\d/.test(blocks[0].text.trim().slice(t.length))) || echoes(blocks[0].text, title))) {
    blocks = blocks.slice(1);
  }
  return { ...page, blocks };
}

/** The title a document without one gives itself: its first page's title, or the first heading on that page. */
function titleFrom(doc: Loose): string | undefined {
  const page = Array.isArray(doc.pages) ? doc.pages.find(isObject) : undefined;
  if (typeof page?.title === 'string' && page.title.trim()) return page.title.trim();
  const heading = Array.isArray(page?.blocks) ? page.blocks.find((b): b is Loose => isObject(b) && b.type === 'heading' && typeof b.text === 'string') : undefined;
  return typeof heading?.text === 'string' && heading.text.trim() ? heading.text.trim() : undefined;
}

/** The whole document, read leniently. A `document` that is not an object is returned unchanged for the validator. */
/**
 * The document of a make_document call. A model often puts kind, theme, title, pages or sheets beside `document`
 * instead of inside it; those fill the gaps the document itself leaves, and nothing already in it is replaced.
 */
export function documentFromCall(input: Record<string, unknown>): unknown {
  const doc = unwrapText(input.document);
  if (!isObject(doc)) return input.document;
  const out: Loose = { ...doc };
  for (const key of ['kind', 'theme', 'title', 'pages', 'sheets'] as const) {
    if (out[key] === undefined && input[key] !== undefined) out[key] = input[key];
  }
  return out;
}

export function forgiveDocument(input: unknown, name?: string): unknown {
  const sent = unwrapText(input);
  if (!isObject(sent)) return sent;
  const doc: Loose = { ...sent };
  if (typeof doc.title !== 'string' || !doc.title.trim()) {
    const title = titleFrom(doc) ?? name?.replace(/[_-]+/g, ' ').trim();
    if (title) doc.title = title;
  }
  const out: Loose = { ...doc };
  if (Array.isArray(doc.pages)) {
    const read = (page: unknown) => {
      const out = forgivePage(page, doc.kind);
      if (!isObject(out) || !Array.isArray(out.blocks)) return out;
      return doc.kind === 'deck' ? { ...out, blocks: out.blocks.map(oneFigure) } : out;
    };
    const pages = doc.pages.map((page, i) => {
      const out = read(page);
      // A flyer draws its page's title, never the document's: "Open Day Flyer" gives way to the event's own name.
      if (i === 0 && doc.kind === 'poster' && isObject(out) && typeof out.title === 'string' && out.title.trim())
        return typeof doc.title === 'string' && NAMES_PAPER.test(out.title) && !NAMES_PAPER.test(doc.title) ? { ...out, title: doc.title } : out;
      if (i === 0) return dropTitleEcho(out, doc.title);
      return out;
    });
    // A poster's first page is titled too, and a heading that only repeats that title is dropped.
    if (doc.kind === 'poster' && isObject(pages[0]) && typeof pages[0].title === 'string') pages[0] = dropTitleEcho(pages[0], pages[0].title);
    // A deck's first slide with a generic title (Overview, Cover...) shows the document's title instead.
    if (doc.kind === 'deck' && isObject(pages[0]) && typeof doc.title === 'string' && doc.title.trim() && GENERIC_COVER.test(String(pages[0].title ?? '').trim())) pages[0] = { ...pages[0], title: doc.title };
    // A report draws its own title above page 1, so a first page titled with the same words would say it twice.
    const firstPage = pages[0];
    if (doc.kind === 'report' && isObject(firstPage) && echoes(firstPage.title, doc.title)) pages[0] = { ...firstPage, title: undefined };
    out.pages = settlePageBreaks(pages, doc.kind);
  }
  delete out.exactPages;
  if (echoes(out.subtitle, out.title)) delete out.subtitle;
  if (Array.isArray(doc.sheets)) out.sheets = doc.sheets.map((sheet, i) => forgiveSheet(sheet, i, typeof doc.title === 'string' ? doc.title : ''));
  // A sheet document sent with its columns and rows at the top level: they become its one sheet.
  else if (doc.kind === 'sheet' && (Array.isArray(doc.columns) || Array.isArray(doc.rows))) {
    const { columns, rows } = doc;
    const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim().slice(0, 31) : 'Sheet1';
    out.sheets = [forgiveSheet({ name: title, columns, rows }, 0, title) as Loose];
    delete out.columns;
    delete out.rows;
  }
  return out;
}

/** A replacement page, read leniently: a JSON string, or a page with `content` words. */
export function forgiveReplacement(input: unknown, kind?: string): unknown {
  return forgivePage(unwrapText(input), kind);
}

/** The file a change means, given with or without its extension. Returns the first candidate that exists, else the name as given. */
export function candidateNames(name: string): string[] {
  return /\.(docx|pptx|xlsx)$/i.test(name) ? [name] : [name, `${name}.docx`, `${name}.pptx`, `${name}.xlsx`];
}
