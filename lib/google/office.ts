/**
 * Google Docs, Sheets and Slides, through their own APIs (checked 1 January 2027):
 *  - Docs: GET documents/{id}?includeTabsContent=true (tabs[].documentTab.body.content); POST documents (create, title);
 *    POST documents/{id}:batchUpdate (requests: insertText, replaceAllText). Scopes for create and batchUpdate include drive.file.
 *  - Sheets: GET spreadsheets/{id}?fields=... (sheets.properties.title, gridProperties.rowCount); GET values/{range} (FORMATTED_VALUE);
 *    PUT values/{range}?valueInputOption=RAW (body: range, majorDimension, values); POST spreadsheets (create). drive.file covers all.
 *  - Slides: GET presentations/{id}; POST presentations (create, title); POST presentations/{id}:batchUpdate. drive.file covers all.
 *
 * Verified on Google's pages (1 January 2027): the URLs, the scope lists above, Document.body.content, Document.tabs[].documentTab.body,
 * StructuralElement.paragraph.elements and .bullet, Presentation.slides, values.get's majorDimension, valueRenderOption (FORMATTED_VALUE
 * default) and dateTimeRenderOption. NOT shown on those pages, so the field names below are Google's resource shapes as we know them and
 * the tests use fixtures of that shape: table.tableRows/tableCells, PageElement.shape.text.textElements, PageElement.table,
 * PageElement.elementGroup.children, transform.translateX/translateY, ValueRange fields, and the request fields of insertText, createShape,
 * createSlide and replaceAllText.
 *
 * Every document's words were written by others: untrusted. Text that is cut says so.
 */
import { apiJson, GoogleError, type Resolved, type Session } from './client';
import { deckModel, makeFromEngine, reportModel, sheetModel, type EngineExtra, type SheetCell } from './engineFiles';

export const DOCS = 'https://docs.googleapis.com/v1/documents';
export const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
export const SLIDES = 'https://slides.googleapis.com/v1/presentations';
/** Rows a sheet read returns at most. A longer sheet is cut and the answer says so. */
export const SHEET_ROW_LIMIT = 1000;
/** Columns a sheet read covers: A to ZZ (702 columns). A wider sheet is cut after ZZ and the answer says so. */
export const SHEET_COLUMN_LIMIT = 702;

// ---------- Docs: reading order ----------

interface Run {
  textRun?: { content?: string };
  person?: { personProperties?: { name?: string; email?: string } };
  richLink?: { richLinkProperties?: { title?: string } };
  dateElement?: { dateElementProperties?: { displayText?: string } };
  inlineObjectElement?: unknown;
}
interface Story { content?: Element[] }
/** A document tab's own stories: its headers, footers and footnotes (read from each tab with includeTabsContent). */
interface DocumentTab { body?: DocBody; headers?: Record<string, Story>; footers?: Record<string, Story>; footnotes?: Record<string, Story> }
interface Paragraph { elements?: Run[]; bullet?: unknown }
interface Cell { content?: Element[] }
interface Element { paragraph?: Paragraph; table?: { tableRows?: Array<{ tableCells?: Cell[] }> } }
interface DocBody { content?: Element[] }
interface Tab { tabProperties?: { title?: string }; childTabs?: Tab[]; documentTab?: DocumentTab }

/**
 * One run of a paragraph as words. A person, link, date or picture is set off with a space on each side, so the words either side
 * do not run into it ("Pat Example" then "Budget sheet", never "ExampleBudget sheet"); bodyText collapses the extra spaces (A6).
 */
function runText(run: Run): string {
  if (run.textRun) return run.textRun.content ?? '';
  if (run.person) return ` ${run.person.personProperties?.name || run.person.personProperties?.email || 'a person'} `;
  if (run.richLink) return ` ${run.richLink.richLinkProperties?.title || 'a link'} `;
  if (run.dateElement) return ` ${run.dateElement.dateElementProperties?.displayText || 'a date'} `;
  if (run.inlineObjectElement) return ' [picture not read] ';
  return '';
}

/** The words of one paragraph. Where a person, link, date or picture sits, runs of spaces are made one space; other spacing is kept. */
function paragraphWords(elements: Run[]): string {
  const joined = elements.map(runText).join('');
  const marked = elements.some((run) => run.person || run.richLink || run.dateElement || run.inlineObjectElement);
  if (!marked) return joined;
  const words = joined.replace(/ {2,}/g, ' ');
  // A line that starts with a person, link, date or picture does not start with the space set before it.
  const first = elements[0];
  const startsMarked = Boolean(first && (first.person || first.richLink || first.dateElement || first.inlineObjectElement));
  return startsMarked ? words.replace(/^ /, '') : words;
}

/** Headers, footers and footnotes of one set of stories, each labelled. */
function storiesText(stories: Record<string, Story> | undefined, label: string): string {
  let out = '';
  for (const story of Object.values(stories ?? {})) {
    const text = bodyText(story.content).trim();
    if (text) out += `${label}: ${text}\n`;
  }
  return out;
}

/** The text of a body in reading order: paragraphs top to bottom, bullets marked, tables row by row with cells joined by a bar. */
export function bodyText(content: Element[] | undefined): string {
  let out = '';
  for (const part of content ?? []) {
    if (part.paragraph) {
      // Text, people, links to files and dates are carried; a picture is named, so it is never silently left out (A6).
      const text = paragraphWords(part.paragraph.elements ?? []);
      if (text.trim() !== '') out += part.paragraph.bullet ? `- ${text.replace(/\n$/, '')}\n` : text;
    } else if (part.table) {
      for (const row of part.table.tableRows ?? []) {
        const cells = (row.tableCells ?? []).map((cell) => bodyText(cell.content).replace(/\s+/g, ' ').trim());
        out += `${cells.join(' | ')}\n`;
      }
    }
  }
  return out;
}

/** Every tab in order, parents before their children, each with its title. A document with no tabs returns its body alone. */
function tabsInOrder(tabs: Tab[] | undefined, depth = 0): string {
  let out = '';
  for (const tab of tabs ?? []) {
    const own = tab.documentTab;
    out += `${'#'.repeat(Math.min(depth + 2, 4))} ${tab.tabProperties?.title ?? 'Tab'}\n${bodyText(own?.body?.content)}${storiesText(own?.headers, 'Header')}${storiesText(own?.footers, 'Footer')}${storiesText(own?.footnotes, 'Footnote')}`;
    out += tabsInOrder(tab.childTabs, depth + 1);
  }
  return out;
}

export async function readDoc(r: Resolved, s: Session, id: string): Promise<{ title: string; text: string }> {
  const doc = await apiJson(r, s, 'GET', `${DOCS}/${encodeURIComponent(id)}?includeTabsContent=true`);
  const tabs = Array.isArray(doc.tabs) ? (doc.tabs as Tab[]) : undefined;
  // Each tab carries its own stories when there are tabs; the document's own are read as before (A6).
  const outside = `${storiesText(doc.headers as Record<string, Story>, 'Header')}${storiesText(doc.footers as Record<string, Story>, 'Footer')}${storiesText(doc.footnotes as Record<string, Story>, 'Footnote')}`;
  const body = tabs?.length ? tabsInOrder(tabs) : bodyText((doc.body as DocBody | undefined)?.content);
  return { title: String(doc.title ?? ''), text: `${outside}${body}` };
}

// ---------- Docs: writes ----------

/** Makes a Word document from paragraphs, built by the document engine and converted by Drive (A4). */
export async function makeDoc(r: Resolved, s: Session, title: string, paragraphs: string[], extra: EngineExtra = {}): Promise<{ id: string; link: string }> {
  return makeFromEngine(r, s, title, reportModel(title, paragraphs, extra));
}

/** Adds text at the end of a document Codoptic made. The end is read first, so the text goes after what is there. */
export async function appendDoc(r: Resolved, s: Session, id: string, text: string): Promise<void> {
  const doc = await apiJson(r, s, 'GET', `${DOCS}/${encodeURIComponent(id)}`);
  const content = ((doc.body as DocBody | undefined)?.content ?? []) as Array<{ endIndex?: number }>;
  const end = Math.max(1, (content[content.length - 1]?.endIndex ?? 2) - 1);
  await apiJson(r, s, 'POST', `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, { requests: [{ insertText: { location: { index: end }, text: `\n${text}` } }] });
}

/** Replaces every match of a phrase in a document Codoptic made. Returns how many were replaced (as Google counts them). */
export async function replaceDocText(r: Resolved, s: Session, id: string, find: string, replace: string): Promise<number> {
  const answer = await apiJson(r, s, 'POST', `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, {
    requests: [{ replaceAllText: { containsText: { text: find, matchCase: true }, replaceText: replace } }],
  });
  const replies = Array.isArray(answer.replies) ? (answer.replies as Array<{ replaceAllText?: { occurrencesChanged?: number } }>) : [];
  return replies.reduce((sum, reply) => sum + (reply.replaceAllText?.occurrencesChanged ?? 0), 0);
}

// ---------- Sheets ----------

export interface SheetRead { title: string; tabs: string[]; sheet: string; rows: string[][]; rowCount: number; columnCount: number; missing: boolean; fromRow: number }

/**
 * The first tab, or the one named. Reads SHEET_ROW_LIMIT rows from `fromRow` (1 by default) across the columns A to ZZ. `missing` is set
 * when the tab named is not there: nothing is read then, and the answer lists the tabs (A7). A row cut is seen from the rows that came
 * back, which is the data, not the grid's empty rows.
 */
export async function readSheet(r: Resolved, s: Session, id: string, sheetName?: string, fromRow = 1): Promise<SheetRead> {
  const meta = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}?fields=properties.title,sheets.properties(title,gridProperties(rowCount,columnCount))`);
  const sheets = Array.isArray(meta.sheets) ? (meta.sheets as Array<{ properties?: { title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }>).map((x) => x.properties ?? {}) : [];
  const names = sheets.map((x) => x.title ?? '');
  const title = String((meta.properties as { title?: string } | undefined)?.title ?? '');
  if (sheetName && !names.includes(sheetName)) return { title, tabs: names, sheet: sheetName, rows: [], rowCount: 0, columnCount: 0, missing: true, fromRow };
  const chosen = sheetName && names.includes(sheetName) ? sheetName : names[0] ?? '';
  const grid = sheets.find((x) => x.title === chosen)?.gridProperties;
  const rowCount = grid?.rowCount ?? 0;
  const columnCount = grid?.columnCount ?? 0;
  const start = Math.max(1, Math.floor(fromRow));
  const range = `'${chosen.replace(/'/g, "''")}'!A${start}:ZZ${start + SHEET_ROW_LIMIT - 1}`;
  const values = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`);
  const rows = Array.isArray(values.values) ? (values.values as unknown[][]).map((row) => row.map((cell) => String(cell ?? ''))) : [];
  return { title, tabs: names, sheet: chosen, rows, rowCount, columnCount, missing: false, fromRow: start };
}

/** Makes a spreadsheet from rows (the first row is the header), built by the engine and converted by Drive. Numbers stay numbers (A4). */
export async function makeSheet(r: Resolved, s: Session, title: string, rows: SheetCell[][] | undefined, extra: EngineExtra = {}): Promise<{ id: string; link: string }> {
  return makeFromEngine(r, s, title, sheetModel(title, rows, extra));
}

/** A1 column letters for a zero-based column: 0 is A, 26 is AA. */
function columnLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** The sheet part (with its "!") and the first cell of a range such as Sheet1!B2 or B2. Undefined when no cell is named. */
function rangeStart(range: string): { sheet: string; column: number; row: number } | undefined {
  const match = /^(.*!)?\$?([A-Za-z]{1,3})\$?(\d+)/.exec(range.trim());
  if (!match) return undefined;
  const letters = match[2]!.toUpperCase();
  const column = [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
  return { sheet: match[1] ?? '', column, row: Number(match[3]) };
}

/**
 * Writes rows of values starting at a range. Text and numbers go in RAW, so a cell that starts with "=" is stored as text and a
 * phone number keeps its zeros. A formula the person asked for ({ formula }) is written in a second step with USER_ENTERED, one cell
 * at a time, so only those cells are read as formulas (Piece 1, point 2).
 */
export async function writeCells(r: Resolved, s: Session, id: string, range: string, rows: SheetCell[][]): Promise<void> {
  const start = rangeStart(range);
  const plain = rows.map((row) => row.map((cell) => (typeof cell === 'object' ? '' : String(cell))));
  await apiJson(r, s, 'PUT', `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { range, majorDimension: 'ROWS', values: plain });
  const formulas: Array<{ range: string; values: string[][] }> = [];
  rows.forEach((row, i) =>
    row.forEach((cell, j) => {
      if (typeof cell !== 'object') return;
      if (!start) throw new GoogleError('model', 'A formula needs a range that names a cell, such as Sheet1!A1.');
      const at = `${start.sheet}${columnLetters(start.column + j)}${start.row + i}`;
      formulas.push({ range: at, values: [[`=${cell.formula.replace(/^=/, '')}`]] });
    }),
  );
  if (formulas.length) {
    await apiJson(r, s, 'POST', `${SHEETS}/${encodeURIComponent(id)}/values:batchUpdate`, { valueInputOption: 'USER_ENTERED', data: formulas });
  }
}

// ---------- Slides ----------

interface Transform { translateX?: number; translateY?: number }
interface PageElement {
  transform?: Transform;
  /** Google's own name and description for an element (a picture's alt text is the description). */
  title?: string;
  description?: string;
  image?: unknown;
  shape?: { text?: { textElements?: Run[] }; placeholder?: { type?: string } };
  table?: { tableRows?: Array<{ tableCells?: Array<{ text?: { textElements?: Run[] } }> }> };
  elementGroup?: { children?: PageElement[] };
}
interface Slide { pageElements?: PageElement[]; slideProperties?: { notesPage?: { pageElements?: PageElement[] } } }

function elementText(element: PageElement): string {
  if (element.elementGroup) return orderedElements(element.elementGroup.children ?? []).map(elementText).join('\n');
  if (element.table) {
    return (element.table.tableRows ?? []).map((row) => (row.tableCells ?? []).map((cell) => (cell.text?.textElements ?? []).map((t) => t.textRun?.content ?? '').join('').replace(/\s+/g, ' ').trim()).join(' | ')).join('\n');
  }
  // A picture is named, with its description when Google has one, so a picture never reads as a gap (Slides reading).
  if (element.image) return `[picture: ${(element.description || element.title || 'no description').trim()}]`;
  return (element.shape?.text?.textElements ?? []).map((t) => t.textRun?.content ?? '').join('').trim();
}

/** Top to bottom, then left to right, by where each element sits. An element with no position keeps its place in the list. */
export function orderedElements(elements: PageElement[]): PageElement[] {
  return elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => (a.element.transform?.translateY ?? 0) - (b.element.transform?.translateY ?? 0) || (a.element.transform?.translateX ?? 0) - (b.element.transform?.translateX ?? 0) || a.index - b.index)
    .map((x) => x.element);
}

/** The speaker notes of a slide: the text of its notes page's body placeholder. */
function notesText(slide: Slide): string {
  const notes = slide.slideProperties?.notesPage?.pageElements ?? [];
  return orderedElements(notes.filter((el) => el.shape?.placeholder?.type === 'BODY')).map(elementText).filter((t) => t !== '').join('\n');
}

/** Each slide's words in reading order, and its speaker notes (empty when there are none). */
export async function readSlides(r: Resolved, s: Session, id: string): Promise<{ title: string; slides: string[]; notes: string[] }> {
  const deck = await apiJson(r, s, 'GET', `${SLIDES}/${encodeURIComponent(id)}`);
  const slides = Array.isArray(deck.slides) ? (deck.slides as Slide[]) : [];
  return {
    title: String(deck.title ?? ''),
    slides: slides.map((slide) => orderedElements(slide.pageElements ?? []).map(elementText).filter((t) => t !== '').join('\n')),
    notes: slides.map(notesText),
  };
}

/** Makes a presentation with one slide per entry, built by the document engine and converted by Drive (A3, A4). */
export async function makeSlides(r: Resolved, s: Session, title: string, slides: string[], extra: EngineExtra = {}): Promise<{ id: string; link: string }> {
  return makeFromEngine(r, s, title, deckModel(title, slides, extra));
}

