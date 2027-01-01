/**
 * The content model for every document. A document is described once, here, and each format is written from it:
 * slides, Word pages, spreadsheets and posters. Nothing in this file knows about Tic, Code Space or Codesign.
 */
import { THEME_NAMES, type Theme, type ThemeName } from './themes';

export type DocumentKind = 'deck' | 'report' | 'sheet' | 'poster';
export const DOCUMENT_KINDS: DocumentKind[] = ['deck', 'report', 'sheet', 'poster'];

export type Block =
  | { type: 'heading'; text: string; level?: 1 | 2 | 3; color?: string; align?: Align; /** Word: the run's size in points, when it differs from the level's style. */ size?: number; /** Word: false when the design's words are not bold, so the heading style's bold is turned off. */ bold?: boolean }
  | { type: 'text'; text: string; runs?: Run[]; color?: string; align?: Align; bold?: boolean; /** Word: the paragraph's own shading (a band or button), #RRGGBB. */ fill?: string; /** Word: the text's size in points, when the design sets it clearly larger than body text. */ size?: number }
  | { type: 'bullets'; items: string[]; ordered?: boolean; levels?: number[]; native?: NativeList; /** The items' ink, #RRGGBB, when the theme's is not right (a band). */ color?: string }
  | { type: 'table'; header: string[]; rows: (string | number)[][]; caption?: string; plain?: boolean; summaryRows?: number; look?: TableLook }
  | { type: 'chart'; kind: 'bar' | 'line' | 'pie'; title?: string; categories: string[]; series: { name: string; values: number[] }[] }
  | { type: 'image'; path: string; alt: string; width?: number; share?: number }
  | { type: 'quote'; text: string; by?: string }
  /** Two or three parts side by side with no lines (Word: a table of one row). `shares` are the parts' widths. */
  /**
   * Parts side by side with no lines. `rows`, when given, is the whole grid (each row's cells) and `cells` is its first row: rows
   * that follow each other share one set of column widths. `rule` draws a line under each row; `rowPad` is the space above and
   * below each row, in CSS pixels; `gap` is the space after each part, in CSS pixels (the design's own gap). `fill` shades the row.
   */
  | { type: 'columns'; cells: Block[][]; shares?: number[]; rows?: Block[][][]; rule?: string; rowPad?: number; gap?: number; /** A band: the row's shading across the width, #RRGGBB. */ fill?: string }
  | { type: 'stat'; value: string; label: string };

/** How a line is set across the page. Only set by a writer that has it (a design); the rest are set by the theme. */
export type Align = 'left' | 'center' | 'right';

/**
 * A table's own look, set by a writer that has one (a design). Only what the design sets is given: a header fill and ink (none
 * when the design has none), the rule colour, column widths as shares of the width, and each column's alignment.
 */
export interface TableLook {
  headFill?: string;
  headInk?: string;
  rule?: string;
  widths?: number[];
  align?: Align[];
  /** The design's padding above and below each row, in CSS pixels. Undefined keeps the writer's own padding. */
  rowPad?: number;
  /** True when the design draws a rule under each row (and none above the table). */
  rowRules?: boolean;
}

/**
 * A list written with Word's own numbering: each item is numbered or bulleted by its own kind, nested items go one level in,
 * and a new `instance` starts a list again at 1. A person who adds a line in Word gets the next number.
 */
export interface NativeList {
  instance: number;
  orderedItems: boolean[];
}

/** A piece of a paragraph with its own look: bold, slant, code, or a link. Plain text is a run with no look at all. */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** A web, mail or phone address. Anything else is written as plain text. */
  href?: string;
  /** Word: the words' own shading (a button's fill), #RRGGBB. */
  fill?: string;
  /** Word: a thin border round the words (an outlined button), #RRGGBB. No fill. */
  outline?: string;
}

export type SlideLayout =
  | 'title' | 'section' | 'statement' | 'content' | 'two-column' | 'picture-text' | 'stat' | 'three-figures'
  | 'comparison' | 'timeline' | 'process' | 'table' | 'chart' | 'quote' | 'closing' | 'points';

export interface Page {
  layout?: SlideLayout;
  title?: string;
  blocks: Block[];
  notes?: string;
  /** A source line for the footer. */
  source?: string;
  /** Starts a new Word page. Word sections otherwise run on. */
  newPage?: boolean;
  /** Word: the page is landscape (a board wider than high). Pages that differ in this start a new section. */
  landscape?: boolean;
  /** A brief's side column: the ask. Other formats leave it out. */
  aside?: Block[];
}

export type ColumnFormat = 'text' | 'number' | 'currency' | 'percent';

export interface SheetColumn {
  header: string;
  format?: ColumnFormat;
  width?: number;
}

export type Cell = string | number | { formula: string };

/** A chart drawn on the sheet from its own cells: labels from one column, values from one or more columns. */
export interface SheetChart {
  kind: 'bar' | 'line';
  title?: string;
  /** Column numbers, counted from 0 (0 is the first column). */
  labels: number;
  values: number[];
}

export interface Sheet {
  name: string;
  /** A title written above the header. Formula references count from the header row, as the model shows them. */
  title?: string;
  columns: SheetColumn[];
  rows: Cell[][];
  freezeHeader?: boolean;
  chart?: SheetChart;
}

export const POSTER_SIZES = ['A4', 'A3', 'square'] as const;
export type PosterSize = (typeof POSTER_SIZES)[number];

/** A poster's paper: size, orientation, and the date and place band shown at the foot. */
export interface PosterFormat {
  size: PosterSize;
  orientation?: 'portrait' | 'landscape';
  date?: string;
  place?: string;
}

/** A letter or meeting minutes: a report with its own layout. */
export type FormKind = 'letter' | 'minutes' | 'brief';

export interface LetterDetails {
  /** The sender's lines, from the top: name, role, address. */
  from?: string[];
  date?: string;
  to?: string[];
  /** The subject line, in bold above the greeting. */
  subject?: string;
  greeting?: string;
  signOff?: string;
  signer?: string;
  signerRole?: string;
  /** Written after the signature. Nothing else follows the signature, for example "Enclosed: budget". */
  enclosed?: string;
}

export interface MinutesDetails {
  meeting?: string;
  date?: string;
  place?: string;
  attendees?: string[];
  /** Shown in the details at the top, beside the date and place. */
  nextMeeting?: string;
}

export interface DocumentModel {
  kind: DocumentKind;
  title: string;
  theme: ThemeName;
  author?: string;
  /** A quiet line under the title, such as the owner of a plan or the audience of a report. */
  subtitle?: string;
  poster?: PosterFormat;
  /** For a report: set to write a letter or meeting minutes in their own layouts. */
  form?: FormKind;
  letter?: LetterDetails;
  minutes?: MinutesDetails;
  pages?: Page[];
  sheets?: Sheet[];
  /** A theme made from a design (fonts and colours). Used in place of `theme` where a writer takes one. */
  customTheme?: Theme;
  /** Word only: false writes no title line (the caller has its own headings). Default true. */
  titleLine?: boolean;
  /** Word only: false leaves the page header empty. Default true, which repeats the title on each page after the first. */
  pageHeader?: boolean;
  /** Word only: the size in points of each heading level's style, where a design sets one size for all headings of a level. */
  headingSizes?: { 1?: number; 2?: number; 3?: number };
  /**
   * Word only: a design's own footer, written once as the footer of every page. `left` is its words; `page` is how its page
   * number reads ("Page 1 of 1", or "1 / 5"), written as Word's own page fields. `rule` is the footer's top rule colour.
   */
  footer?: { left: string; page: 'page-of' | 'slash'; rule?: string };
}

export type ValidResult = { ok: true; document: DocumentModel } | { ok: false; errors: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const MAX_PAGES = 60;
const MAX_TEXT = 4000;

/** A formula is a string with balanced brackets and quotes. The engine does not calculate it; Excel or LibreOffice does. */
export function formulaProblem(formula: string): string | undefined {
  const body = formula.startsWith('=') ? formula.slice(1) : formula;
  if (!body.trim()) return 'an empty formula';
  let depth = 0;
  let quoted = false;
  for (const ch of body) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '(') depth++;
    else if (!quoted && ch === ')') depth--;
    if (depth < 0) return 'a closing bracket with no opening bracket';
  }
  if (depth !== 0 || quoted) return 'unbalanced brackets or quotes';
  return undefined;
}

function checkBlock(block: unknown, where: string, errors: string[]): void {
  if (!isObject(block) || !str(block.type)) {
    errors.push(`${where}: a block needs a type`);
    return;
  }
  switch (block.type) {
    case 'heading':
    case 'text':
    case 'quote':
      if (!str(block.text) || block.text.length > MAX_TEXT) errors.push(`${where}: ${block.type} needs text up to ${MAX_TEXT} characters`);
      return;
    case 'bullets':
      if (!Array.isArray(block.items) || block.items.length === 0 || !block.items.every(str)) errors.push(`${where}: bullets need a list of text items`);
      return;
    case 'table': {
      if (!Array.isArray(block.header) || !block.header.every(str)) errors.push(`${where}: a table needs a header list`);
      if (!Array.isArray(block.rows)) errors.push(`${where}: a table needs rows`);
      else if ((block as { summaryRows?: unknown }).summaryRows !== undefined && (!Number.isInteger((block as { summaryRows?: unknown }).summaryRows) || Number((block as { summaryRows?: unknown }).summaryRows) < 0)) errors.push(`${where}: summaryRows must be a whole number`);
      else if (block.rows.some((r) => !Array.isArray(r) || r.length !== (block.header as unknown[])?.length)) errors.push(`${where}: every table row must match the header width`);
      return;
    }
    case 'chart': {
      if (!['bar', 'line', 'pie'].includes(String(block.kind))) errors.push(`${where}: chart kind must be bar, line or pie`);
      if (!Array.isArray(block.categories) || block.categories.length === 0) errors.push(`${where}: chart needs categories`);
      if (!Array.isArray(block.series) || block.series.length === 0) errors.push(`${where}: chart needs at least one series`);
      else
        for (const s of block.series as unknown[]) {
          if (!isObject(s) || !Array.isArray(s.values) || !s.values.every((n) => typeof n === 'number' && Number.isFinite(n)))
            errors.push(`${where}: each chart series needs numeric values`);
          else if (Array.isArray(block.categories) && s.values.length !== block.categories.length)
            errors.push(`${where}: series "${String(s.name)}" has ${s.values.length} values for ${block.categories.length} categories`);
        }
      return;
    }
    case 'image': {
      if (!str(block.path) || !/\.(png|jpe?g)$/i.test(block.path)) errors.push(`${where}: a picture must be a PNG or JPEG file`);
      if (!str(block.alt) || !block.alt.trim()) errors.push(`${where}: a picture needs alt text`);
      return;
    }
    case 'stat':
      if (!str(block.value) || !str(block.label)) errors.push(`${where}: a stat needs a value and a label`);
      return;
    default:
      errors.push(`${where}: unknown block type "${block.type}"`);
  }
}

function checkPage(page: unknown, where: string, errors: string[]): void {
  if (!isObject(page)) return void errors.push(`${where}: a page must be an object`);
  if (page.title !== undefined && (!str(page.title) || page.title.length > 300)) errors.push(`${where}: a page title must be text up to 300 characters`);
  if (!Array.isArray(page.blocks)) return void errors.push(`${where}: a page needs a blocks list`);
  page.blocks.forEach((b, i) => checkBlock(b, `${where} block ${i + 1}`, errors));
  if (page.aside !== undefined) {
    if (!Array.isArray(page.aside)) errors.push(`${where}: aside must be a list of blocks`);
    else page.aside.forEach((b, i) => checkBlock(b, `${where} side block ${i + 1}`, errors));
  }
}

/** Checks the shape of a document. It returns a clean model or the list of things to fix, each naming the page or sheet. */
export function validateDocument(input: unknown): ValidResult {
  const errors: string[] = [];
  if (!isObject(input)) return { ok: false, errors: ['the document must be an object'] };
  const kind = input.kind;
  const theme = input.theme ?? 'plain';
  if (!DOCUMENT_KINDS.includes(kind as DocumentKind) || !THEME_NAMES.includes(theme as ThemeName))
    errors.push(`kind must be one of ${DOCUMENT_KINDS.join(', ')} and theme one of ${THEME_NAMES.join(', ')}`);
  // A form is only a letter or minutes, and only a report can be one.
  if (input.form !== undefined && (!['letter', 'minutes', 'brief'].includes(input.form as string) || kind !== 'report'))
    errors.push('form must be letter, minutes or brief, and only a report can take one');
  if (!str(input.title) || !input.title.trim()) errors.push('the document needs a title');
  if (input.poster !== undefined) {
    const p = input.poster as Record<string, unknown>;
    if (!isObject(p) || !POSTER_SIZES.includes(p.size as PosterSize)) errors.push(`poster size must be ${POSTER_SIZES.join(', ')}`);
    else if (p.orientation !== undefined && p.orientation !== 'portrait' && p.orientation !== 'landscape') errors.push('poster orientation must be portrait or landscape');
  }
  if (kind === 'sheet') {
    if (!Array.isArray(input.sheets) || input.sheets.length === 0) errors.push('a sheet document needs at least one sheet');
    else
      input.sheets.forEach((s: unknown, i) => {
        if (!isObject(s) || !str(s.name) || !s.name.trim() || s.name.length > 31) return void errors.push(`sheet ${i + 1}: needs a name up to 31 characters`);
        if (!Array.isArray(s.columns) || s.columns.length === 0) {
          const hint = 'cells' in s ? ' A sheet takes columns and rows, not cells: columns is a list of headers, rows is a list of rows.' : '';
          return void errors.push(`sheet "${s.name}": needs columns, a list of headers.${hint}`);
        }
        if (!Array.isArray(s.rows)) return void errors.push(`sheet "${s.name}": needs rows`);
        if (s.chart !== undefined) {
          const ch = s.chart as Record<string, unknown>;
          const cols = (s.columns as unknown[]).length;
          const colOk = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < cols;
          if (!isObject(s.chart) || !['bar', 'line'].includes(ch.kind as string)) errors.push(`sheet "${s.name}": chart kind must be bar or line`);
          else if (!colOk(ch.labels) || !Array.isArray(ch.values) || ch.values.length === 0 || !ch.values.every(colOk))
            errors.push(`sheet "${s.name}": chart labels and values must be column numbers from 0 to ${cols - 1}`);
        }
        s.rows.forEach((row: unknown, r) => {
          if (!Array.isArray(row)) return void errors.push(`sheet "${s.name}" row ${r + 1}: must be a list of cells`);
          row.forEach((cell: unknown, c) => {
            if (isObject(cell)) {
              const problem = str(cell.formula) ? formulaProblem(cell.formula) : 'a formula cell needs a formula text';
              if (problem) errors.push(`sheet "${s.name}" row ${r + 1} column ${c + 1}: ${problem}`);
            } else if (!(typeof cell === 'string' || (typeof cell === 'number' && Number.isFinite(cell)))) {
              errors.push(`sheet "${s.name}" row ${r + 1} column ${c + 1}: a cell must be text, a number or a formula`);
            }
          });
        });
      });
  } else {
    if (!Array.isArray(input.pages) || input.pages.length === 0) errors.push('a document needs at least one page');
    else if (input.pages.length > MAX_PAGES) errors.push(`at most ${MAX_PAGES} pages`);
    else input.pages.forEach((p, i) => checkPage(p, `page ${i + 1}`, errors));
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, document: { ...(input as unknown as DocumentModel), theme: theme as ThemeName } };
}
