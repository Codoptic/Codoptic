/**
 * Recipes: for a common kind of document the model gives the content in named fields, and the engine composes the
 * page. A letter has a sender, a date, a recipient, a subject, paragraphs, a closing and a signature; a brief has a
 * summary, three to five facts, two or three sections, the ask and a contact; a report has sections; a budget has
 * typed columns and rows. The recipe is turned into the document model, which the writers already draw.
 *
 * Nothing is invented. A field that is missing or still a placeholder ("[Street address]", "TBC") is left out and never
 * shown. A recipe that cannot stand without a field says which one.
 */
import type { Block, Cell, DocumentModel, Page, Sheet, SheetColumn } from './model';
import { THEME_NAMES, type ThemeName } from './themes';

export const RECIPES = ['letter', 'brief', 'report', 'budget'] as const;
export type RecipeName = (typeof RECIPES)[number];
export type RecipeResult = { ok: true; document: DocumentModel } | { ok: false; errors: string[] };

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A placeholder is a bracketed or unfinished word, which is never shown to the person. */
const PLACEHOLDER = /^\s*(?:[[<{].*[\]>}]|tbc|tba|tbd|xx+|n\/a|\?+)\s*$/i;

/** Text from a field: trimmed, and empty when it is missing, not text, or a placeholder. */
export function clean(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return PLACEHOLDER.test(text) ? '' : text;
}

/** Lines from a field that may be text (one line per line break), a list, or an object of named lines. */
function linesOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linesOf);
  if (typeof value === 'string') return value.split(/\r?\n/).map(clean).filter(Boolean);
  return [];
}

/** Sender or recipient: an object with a name, role, organisation and address, or plain text lines. */
function partyLines(value: unknown, keys: string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => partyLines(item, keys));
  if (!isObject(value)) return linesOf(value);
  return keys.flatMap((k) => linesOf(value[k]));
}

/** A paragraph list: text items, and any stray word that is not text is dropped. */
function paragraphsOf(value: unknown): string[] {
  if (typeof value === 'string') return linesOf(value);
  if (!Array.isArray(value)) return [];
  return value.map((item) => (isObject(item) ? clean(item.text) : clean(item))).filter(Boolean);
}

const textBlock = (text: string): Block => ({ type: 'text', text });

function letterRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const errors: string[] = [];
  const subject = clean(r.subject);
  const paragraphs = paragraphsOf(r.paragraphs);
  if (!subject || paragraphs.length === 0) errors.push('a letter needs a subject and at least one paragraph in paragraphs');
  const to = partyLines(r.to, ['name', 'role', 'organisation', 'address']);
  const signature = isObject(r.signature) ? r.signature : { name: r.signature };
  const signer = clean(signature.name);
  if (!signer) errors.push('a letter needs the signer name in signature');
  if (errors.length) return { ok: false, errors };
  const greeting = clean(r.greeting) || undefined;
  const closing = clean(r.closing) || (greeting && !/sir or madam|to whom/i.test(greeting) ? 'Yours sincerely' : 'Yours faithfully');
  const from = partyLines(r.from, ['name', 'role', 'address']);
  const document: DocumentModel = {
    kind: 'report',
    form: 'letter',
    title: subject,
    theme,
    letter: {
      from: from.length ? from : undefined,
      date: clean(r.date) || undefined,
      to: to.length ? to : undefined,
      subject,
      greeting,
      signOff: closing,
      signer,
      signerRole: clean(signature.role) || undefined,
      enclosed: clean(r.enclosed) || undefined,
    },
    pages: [{ title: subject, blocks: paragraphs.map(textBlock) }],
  };
  return { ok: true, document };
}

function briefRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const errors: string[] = [];
  const title = clean(r.title);
  const summary = clean(r.summary);
  const facts = (Array.isArray(r.facts) ? r.facts : []).filter(isObject).map((f) => ({ label: clean(f.label), value: clean(f.value) })).filter((f) => f.label && f.value);
  const sections = (Array.isArray(r.sections) ? r.sections : []).filter(isObject).map((s) => ({ heading: clean(s.heading), text: paragraphsOf(s.text) })).filter((s) => s.heading && s.text.length);
  const ask = clean(r.ask);
  if (!title) errors.push('a brief needs a title');
  if (!summary) errors.push('a brief needs a one-sentence summary');
  if (facts.length < 3 || facts.length > 5) errors.push('a brief needs 3 to 5 facts, each with a label and a value');
  if (sections.length < 1 || sections.length > 3) errors.push('a brief needs 1 to 3 sections, each with a heading and text');
  if (!ask) errors.push('a brief needs the ask');
  if (errors.length) return { ok: false, errors };
  const blocks: Block[] = [textBlock(summary), ...facts.map((f): Block => ({ type: 'stat', value: f.value, label: f.label }))];
  for (const s of sections) blocks.push({ type: 'heading', text: s.heading, level: 2 }, ...s.text.map(textBlock));
  const page: Page = { blocks, aside: [{ type: 'heading', text: 'The ask', level: 2 }, textBlock(ask)] };
  const contact = paragraphsOf(r.contact).join('\n') || undefined;
  if (contact) page.notes = contact;
  return { ok: true, document: { kind: 'report', form: 'brief', title, theme, pages: [page] } };
}

function reportRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const errors: string[] = [];
  const title = clean(r.title);
  const summary = clean(r.summary);
  if (!title) errors.push('a report needs a title');
  if (!summary) errors.push('a report needs a summary');
  const sections = (Array.isArray(r.sections) ? r.sections : []).filter(isObject);
  if (sections.length === 0) errors.push('a report needs at least one section');
  if (errors.length) return { ok: false, errors };
  const pages: Page[] = [];
  const subtitle = clean(r.subtitle);
  pages.push({ title: 'Summary', blocks: [...(subtitle ? [textBlock(subtitle)] : []), textBlock(summary)] });
  for (const s of sections) {
    const heading = clean(s.heading);
    if (!heading) {
      errors.push('every section needs a heading');
      continue;
    }
    const blocks: Block[] = paragraphsOf(s.paragraphs).map(textBlock);
    if (isObject(s.table)) {
      const header = Array.isArray(s.table.header) ? s.table.header.map(clean) : [];
      const rows = Array.isArray(s.table.rows) ? s.table.rows.filter(Array.isArray).map((row) => row.map((c) => (typeof c === 'number' ? c : clean(c)))) : [];
      if (header.length && rows.length) blocks.push({ type: 'table', header, rows });
    }
    if (isObject(s.chart) && Array.isArray(s.chart.categories) && Array.isArray(s.chart.series)) {
      blocks.push({ type: 'chart', kind: s.chart.kind === 'line' || s.chart.kind === 'pie' ? s.chart.kind : 'bar', title: clean(s.chart.title) || undefined, categories: s.chart.categories.map(clean), series: s.chart.series.filter(isObject).map((x) => ({ name: clean(x.name), values: (Array.isArray(x.values) ? x.values : []).map(Number) })) });
    }
    const items = linesOf(s.list);
    if (items.length) blocks.push({ type: 'bullets', items });
    if (isObject(s.quote) && clean(s.quote.text)) blocks.push({ type: 'quote', text: clean(s.quote.text), by: clean(s.quote.by) || undefined });
    if (blocks.length === 0) {
      errors.push(`section "${heading}" needs paragraphs, a table, a chart, a list or a quote`);
      continue;
    }
    pages.push({ title: heading, blocks });
  }
  const steps = linesOf(r.nextSteps);
  if (steps.length) pages.push({ title: 'Next steps', blocks: [{ type: 'bullets', items: steps }] });
  if (errors.length) return { ok: false, errors };
  return { ok: true, document: { kind: 'report', title, theme, pages } };
}

/** The sheet format of each column type. Text and dates are written as they are. */
const FORMAT: Record<string, SheetColumn['format']> = { money: 'currency', percent: 'percent', number: 'number', text: undefined, date: undefined };
const COLUMN_TYPES = Object.keys(FORMAT);

/** A cell read as a number for number and money columns: "$7,200" becomes 7200. Text and formulas are kept as they are. */
function numberCell(value: unknown): Cell {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (isObject(value) && typeof value.formula === 'string') return { formula: value.formula };
  if (typeof value === 'string') {
    const n = Number(value.replace(/[$,%\s,]/g, ''));
    if (value.trim() !== '' && Number.isFinite(n)) return n;
    return clean(value);
  }
  return '';
}

function budgetRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const errors: string[] = [];
  const title = clean(r.title);
  if (!title) errors.push('a budget needs a title');
  const rawColumns = (Array.isArray(r.columns) ? r.columns : []).filter(isObject);
  if (rawColumns.length === 0) errors.push('a budget needs columns, each with a header and a type');
  const columns: (SheetColumn & { total: boolean; type: string })[] = rawColumns.map((c) => {
    const type = COLUMN_TYPES.includes(String(c.type)) ? String(c.type) : 'text';
    return { header: clean(c.header) || 'Column', format: FORMAT[type], type, total: c.total === true };
  });
  const rows = (Array.isArray(r.rows) ? r.rows : []).filter(Array.isArray).map((row) => columns.map((c, i) => (c.type === 'money' || c.type === 'number' || c.type === 'percent' ? numberCell(row[i]) : (typeof row[i] === 'object' && row[i] !== null && 'formula' in (row[i] as Loose) ? numberCell(row[i]) : clean(row[i])))));
  if (rows.length === 0) errors.push('a budget needs at least one row');
  if (errors.length) return { ok: false, errors };
  const last = rows.length + 1;
  const sheetRows: Cell[][] = rows;
  if (columns.some((c) => c.total)) {
    sheetRows.push(columns.map((c, i) => (i === 0 ? 'Total' : c.total ? { formula: `SUM(${columnLetter(i)}2:${columnLetter(i)}${last})` } : '')));
  }
  const sheet: Sheet = {
    name: (clean(r.sheet) || 'Budget').slice(0, 31),
    title,
    columns: columns.map(({ header, format }) => ({ header, format })),
    rows: sheetRows,
    freezeHeader: true,
  };
  return { ok: true, document: { kind: 'sheet', title, theme, sheets: [sheet] } };
}

/** A column letter for a 0-based index: 0 is A, 26 is AA. */
export function columnLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** Turns a recipe into a document model, or says which fields are missing. Any other value is not a recipe. */
export function recipeToDocument(input: unknown): RecipeResult {
  if (!isObject(input)) return { ok: false, errors: ['a recipe must be an object with a recipe name'] };
  const name = String(input.recipe ?? '');
  const theme = (THEME_NAMES.includes(input.theme as ThemeName) ? input.theme : 'plain') as ThemeName;
  if (name === 'letter') return letterRecipe(input, theme);
  if (name === 'brief') return briefRecipe(input, theme);
  if (name === 'report') return reportRecipe(input, theme);
  if (name === 'budget') return budgetRecipe(input, theme);
  return { ok: false, errors: [`recipe must be one of ${RECIPES.join(', ')}`] };
}
