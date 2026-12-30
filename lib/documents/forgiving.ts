/**
 * Reads what a small model sends as the names the document schema means. Nothing is invented: a word, column or formula
 * is only renamed or unwrapped. Anything else is left for the validator, which says what is missing.
 */

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === 'object' && !Array.isArray(v);

/** A document may arrive as its JSON text. Parsed here; anything that is not JSON is returned as it was. */
function unwrapText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** `content` is the words of a text, heading or quote block, the name the schema calls `text`. */
function forgiveBlock(block: unknown): unknown {
  if (!isObject(block)) return block;
  if (block.text === undefined && typeof block.content === 'string') {
    const { content, ...rest } = block;
    return { ...rest, text: content };
  }
  return block;
}

export function forgivePage(page: unknown): unknown {
  if (!isObject(page) || !Array.isArray(page.blocks)) return page;
  return { ...page, blocks: page.blocks.map(forgiveBlock) };
}

/** A formula is written without its leading equals sign: "=SUM(B2:B4)" becomes "SUM(B2:B4)". */
function forgiveCell(cell: unknown): unknown {
  if (isObject(cell) && typeof cell.formula === 'string' && cell.formula.startsWith('=')) return { ...cell, formula: cell.formula.slice(1) };
  return cell;
}

function forgiveSheet(sheet: unknown): unknown {
  if (!isObject(sheet)) return sheet;
  const out: Loose = { ...sheet };
  if (Array.isArray(sheet.columns)) out.columns = sheet.columns.map((c) => (typeof c === 'string' ? { header: c } : c));
  if (Array.isArray(sheet.rows)) out.rows = sheet.rows.map((row) => (Array.isArray(row) ? row.map(forgiveCell) : row));
  return out;
}

/** The whole document, read leniently. A `document` that is not an object is returned unchanged for the validator. */
export function forgiveDocument(input: unknown): unknown {
  const doc = unwrapText(input);
  if (!isObject(doc)) return doc;
  const out: Loose = { ...doc };
  if (Array.isArray(doc.pages)) out.pages = doc.pages.map(forgivePage);
  if (Array.isArray(doc.sheets)) out.sheets = doc.sheets.map(forgiveSheet);
  return out;
}

/** A replacement page, read leniently: a JSON string, or a page with `content` words. */
export function forgiveReplacement(input: unknown): unknown {
  return forgivePage(unwrapText(input));
}

/** The file a change means, given with or without its extension. Returns the first candidate that exists, else the name as given. */
export function candidateNames(name: string): string[] {
  return /\.(docx|pptx|xlsx)$/i.test(name) ? [name] : [name, `${name}.docx`, `${name}.pptx`, `${name}.xlsx`];
}
