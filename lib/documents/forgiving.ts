/**
 * Reads what a small model sends as the names the document schema means. Nothing is invented: a word, column or formula
 * is only renamed or unwrapped. Anything else is left for the validator, which says what is missing.
 */

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === 'object' && !Array.isArray(v);

/** The closers a JSON text is missing, read from its brackets outside strings. Empty when the brackets already balance. */
function missingClosers(text: string): string {
  const stack: string[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  return inString ? '' : stack.reverse().join('');
}

/** A document may arrive as its JSON text, sometimes missing its last closing brackets. Anything else is returned as it was. */
function unwrapText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    const closers = missingClosers(value);
    if (closers) {
      try {
        return JSON.parse(value + closers) as unknown;
      } catch {
        return value;
      }
    }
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
  let blocks = page.blocks.map(forgiveBlock);
  // The page title is already drawn as the page's heading, so a first heading with the same words is dropped.
  const first = blocks[0];
  if (typeof page.title === 'string' && isObject(first) && first.type === 'heading' && typeof first.text === 'string' && first.text.trim().toLowerCase() === page.title.trim().toLowerCase()) {
    blocks = blocks.slice(1);
  }
  return { ...page, blocks };
}

/** A formula is written without its leading equals sign: "=SUM(B2:B4)" becomes "SUM(B2:B4)". */
function forgiveCell(cell: unknown): unknown {
  if (isObject(cell) && typeof cell.formula === 'string' && cell.formula.startsWith('=')) return { ...cell, formula: cell.formula.slice(1) };
  return cell;
}

/** A format read from the header and the values: money words give currency, percent words or fractions give percent, other numbers give number. */
function inferFormat(header: string, values: unknown[]): string | undefined {
  const numbers = values.filter((v): v is number => typeof v === 'number');
  if (numbers.length === 0) return undefined;
  if (/cost|price|total|amount|budget|spend|fee|pay|\$|£|€|revenue/i.test(header)) return 'currency';
  if (/%|percent|rate|share|ratio/i.test(header)) return 'percent';
  return 'number';
}

function forgiveSheet(sheet: unknown, index = 0): unknown {
  if (!isObject(sheet)) return sheet;
  const out: Loose = { ...sheet };
  if (typeof sheet.name !== 'string' || !sheet.name.trim()) out.name = `Sheet${index + 1}`;
  if (Array.isArray(sheet.columns)) {
    const rows = Array.isArray(sheet.rows) ? (sheet.rows as unknown[]) : [];
    out.columns = sheet.columns.map((c, i) => {
      const col: Loose = typeof c === 'string' ? { header: c } : { ...(c as Loose) };
      if (!col.format) col.format = inferFormat(String(col.header ?? ''), rows.map((r) => (Array.isArray(r) ? r[i] : undefined)));
      return col;
    });
  }
  if (Array.isArray(sheet.rows)) out.rows = sheet.rows.map((row) => (Array.isArray(row) ? row.map(forgiveCell) : row));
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

/** A new section starts a new page only when the page before is at least about 60% full; otherwise it flows on. */
function settlePageBreaks(pages: unknown[]): unknown[] {
  return pages.map((page, i) => {
    if (i === 0 || !isObject(page) || page.newPage !== true) return page;
    if (pageFill(pages[i - 1]) >= 0.6) return page;
    const { newPage: _drop, ...rest } = page;
    return rest;
  });
}

/** The first page's leading headings that only repeat the document title (or start with it) are dropped: the title is drawn once. */
function dropTitleEcho(page: unknown, title: unknown): unknown {
  if (!isObject(page) || !Array.isArray(page.blocks) || typeof title !== 'string' || !title.trim()) return page;
  const t = title.trim().toLowerCase();
  let blocks = page.blocks as Loose[];
  while (blocks.length && isObject(blocks[0]) && blocks[0].type === 'heading' && typeof blocks[0].text === 'string' && blocks[0].text.trim().toLowerCase().startsWith(t)) {
    blocks = blocks.slice(1);
  }
  return { ...page, blocks };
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

export function forgiveDocument(input: unknown): unknown {
  const doc = unwrapText(input);
  if (!isObject(doc)) return doc;
  const out: Loose = { ...doc };
  if (Array.isArray(doc.pages)) {
    const pages = doc.pages.map((page, i) => (i === 0 ? dropTitleEcho(forgivePage(page), doc.title) : forgivePage(page)));
    out.pages = settlePageBreaks(pages);
  }
  if (Array.isArray(doc.sheets)) out.sheets = doc.sheets.map((sheet, i) => forgiveSheet(sheet, i));
  // A sheet document sent with its columns and rows at the top level: they become its one sheet.
  else if (doc.kind === 'sheet' && (Array.isArray(doc.columns) || Array.isArray(doc.rows))) {
    const { columns, rows } = doc;
    const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim().slice(0, 31) : 'Sheet1';
    out.sheets = [forgiveSheet({ name: title, columns, rows }) as Loose];
    delete out.columns;
    delete out.rows;
  }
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
