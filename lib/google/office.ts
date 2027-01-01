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
import { apiJson, type Resolved, type Session } from './client';

export const DOCS = 'https://docs.googleapis.com/v1/documents';
export const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
export const SLIDES = 'https://slides.googleapis.com/v1/presentations';
/** Rows a sheet read returns at most. A longer sheet is cut and the answer says so. */
export const SHEET_ROW_LIMIT = 1000;

// ---------- Docs: reading order ----------

interface Run { textRun?: { content?: string } }
interface Paragraph { elements?: Run[]; bullet?: unknown }
interface Cell { content?: Element[] }
interface Element { paragraph?: Paragraph; table?: { tableRows?: Array<{ tableCells?: Cell[] }> } }
interface DocBody { content?: Element[] }
interface Tab { tabProperties?: { title?: string }; childTabs?: Tab[]; documentTab?: { body?: DocBody } }

/** The text of a body in reading order: paragraphs top to bottom, bullets marked, tables row by row with cells joined by a bar. */
export function bodyText(content: Element[] | undefined): string {
  let out = '';
  for (const part of content ?? []) {
    if (part.paragraph) {
      const text = (part.paragraph.elements ?? []).map((run) => run.textRun?.content ?? '').join('');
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
    out += `${'#'.repeat(Math.min(depth + 2, 4))} ${tab.tabProperties?.title ?? 'Tab'}\n${bodyText(tab.documentTab?.body?.content)}`;
    out += tabsInOrder(tab.childTabs, depth + 1);
  }
  return out;
}

export async function readDoc(r: Resolved, s: Session, id: string): Promise<{ title: string; text: string }> {
  const doc = await apiJson(r, s, 'GET', `${DOCS}/${encodeURIComponent(id)}?includeTabsContent=true`);
  const tabs = Array.isArray(doc.tabs) ? (doc.tabs as Tab[]) : undefined;
  const headers = doc.headers && typeof doc.headers === 'object' ? Object.values(doc.headers as Record<string, { content?: Element[] }>) : [];
  const headerText = headers.map((h) => bodyText(h.content)).filter((t) => t.trim() !== '').map((t) => `Header: ${t}`).join('');
  const body = tabs?.length ? tabsInOrder(tabs) : bodyText((doc.body as DocBody | undefined)?.content);
  return { title: String(doc.title ?? ''), text: `${headerText}${body}` };
}

// ---------- Docs: writes ----------

/** Makes a document with a title and paragraphs. Returns its id. The person asked for it, so the tool does not ask in Tic. */
export async function makeDoc(r: Resolved, s: Session, title: string, paragraphs: string[]): Promise<string> {
  const created = await apiJson(r, s, 'POST', DOCS, { title });
  const id = String(created.documentId ?? '');
  const text = paragraphs.join('\n') + '\n';
  if (paragraphs.length) await apiJson(r, s, 'POST', `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, { requests: [{ insertText: { location: { index: 1 }, text } }] });
  return id;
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

export interface SheetRead { title: string; tabs: string[]; sheet: string; rows: string[][]; rowCount: number; missing: boolean; fromRow: number }

/**
 * The first tab, or the one named. Reads SHEET_ROW_LIMIT rows from `fromRow` (1 by default) across the columns A to ZZ. `missing` is set
 * when the tab named is not there: nothing is read then, and the answer lists the tabs (A7). A row cut is seen from the rows that came
 * back, which is the data, not the grid's empty rows.
 */
export async function readSheet(r: Resolved, s: Session, id: string, sheetName?: string, fromRow = 1): Promise<SheetRead> {
  const meta = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}?fields=properties.title,sheets.properties(title,gridProperties(rowCount))`);
  const sheets = Array.isArray(meta.sheets) ? (meta.sheets as Array<{ properties?: { title?: string; gridProperties?: { rowCount?: number } } }>).map((x) => x.properties ?? {}) : [];
  const names = sheets.map((x) => x.title ?? '');
  const title = String((meta.properties as { title?: string } | undefined)?.title ?? '');
  if (sheetName && !names.includes(sheetName)) return { title, tabs: names, sheet: sheetName, rows: [], rowCount: 0, missing: true, fromRow };
  const chosen = sheetName && names.includes(sheetName) ? sheetName : names[0] ?? '';
  const rowCount = sheets.find((x) => x.title === chosen)?.gridProperties?.rowCount ?? 0;
  const start = Math.max(1, Math.floor(fromRow));
  const range = `'${chosen.replace(/'/g, "''")}'!A${start}:ZZ${start + SHEET_ROW_LIMIT - 1}`;
  const values = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`);
  const rows = Array.isArray(values.values) ? (values.values as unknown[][]).map((row) => row.map((cell) => String(cell ?? ''))) : [];
  return { title, tabs: names, sheet: chosen, rows, rowCount, missing: false, fromRow: start };
}

/** Makes a spreadsheet with one tab of rows. Returns its id. */
export async function makeSheet(r: Resolved, s: Session, title: string, rows: string[][]): Promise<string> {
  const created = await apiJson(r, s, 'POST', SHEETS, { properties: { title }, sheets: [{ properties: { title: 'Sheet1' } }] });
  const id = String(created.spreadsheetId ?? '');
  const tab = ((created.sheets as Array<{ properties?: { title?: string } }> | undefined)?.[0]?.properties?.title) ?? 'Sheet1';
  if (rows.length) await writeCells(r, s, id, `'${tab.replace(/'/g, "''")}'!A1`, rows);
  return id;
}

/** Writes rows of values starting at a range. RAW, so a cell that starts with "=" is stored as text and never as a formula. */
export async function writeCells(r: Resolved, s: Session, id: string, range: string, rows: string[][]): Promise<void> {
  await apiJson(r, s, 'PUT', `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { range, majorDimension: 'ROWS', values: rows });
}

// ---------- Slides ----------

interface Transform { translateX?: number; translateY?: number }
interface PageElement {
  transform?: Transform;
  shape?: { text?: { textElements?: Run[] } };
  table?: { tableRows?: Array<{ tableCells?: Array<{ text?: { textElements?: Run[] } }> }> };
  elementGroup?: { children?: PageElement[] };
}
interface Slide { pageElements?: PageElement[] }

function elementText(element: PageElement): string {
  if (element.elementGroup) return orderedElements(element.elementGroup.children ?? []).map(elementText).join('\n');
  if (element.table) {
    return (element.table.tableRows ?? []).map((row) => (row.tableCells ?? []).map((cell) => (cell.text?.textElements ?? []).map((t) => t.textRun?.content ?? '').join('').replace(/\s+/g, ' ').trim()).join(' | ')).join('\n');
  }
  return (element.shape?.text?.textElements ?? []).map((t) => t.textRun?.content ?? '').join('').trim();
}

/** Top to bottom, then left to right, by where each element sits. An element with no position keeps its place in the list. */
export function orderedElements(elements: PageElement[]): PageElement[] {
  return elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => (a.element.transform?.translateY ?? 0) - (b.element.transform?.translateY ?? 0) || (a.element.transform?.translateX ?? 0) - (b.element.transform?.translateX ?? 0) || a.index - b.index)
    .map((x) => x.element);
}

export async function readSlides(r: Resolved, s: Session, id: string): Promise<{ title: string; slides: string[] }> {
  const deck = await apiJson(r, s, 'GET', `${SLIDES}/${encodeURIComponent(id)}`);
  const slides = Array.isArray(deck.slides) ? (deck.slides as Slide[]) : [];
  return {
    title: String(deck.title ?? ''),
    slides: slides.map((slide) => orderedElements(slide.pageElements ?? []).map(elementText).filter((t) => t !== '').join('\n')),
  };
}

/** Makes a presentation with one text slide per entry. Returns its id. Each slide is a blank slide with one text box. */
export async function makeSlides(r: Resolved, s: Session, title: string, slides: string[]): Promise<string> {
  const created = await apiJson(r, s, 'POST', SLIDES, { title });
  const id = String(created.presentationId ?? '');
  const defaultSlide = (created.slides as Array<{ objectId?: string }> | undefined)?.[0]?.objectId;
  const requests: Array<Record<string, unknown>> = [];
  slides.forEach((text, i) => {
    // Ids are 5 to 50 characters (Google's rule): "box0" was four, and every slide was refused (A3).
    const page = `codoptic-page-${i}`;
    const box = `codoptic-box-${i}`;
    requests.push({ createSlide: { objectId: page, slideLayoutReference: { predefinedLayout: 'BLANK' } } });
    requests.push({ createShape: { objectId: box, shapeType: 'TEXT_BOX', elementProperties: { pageObjectId: page, size: { width: { magnitude: 600, unit: 'PT' }, height: { magnitude: 300, unit: 'PT' } }, transform: { scaleX: 1, scaleY: 1, translateX: 50, translateY: 50, unit: 'PT' } } } });
    requests.push({ insertText: { objectId: box, insertionIndex: 0, text } });
  });
  if (defaultSlide) requests.push({ deleteObject: { objectId: defaultSlide } });
  if (requests.length) await apiJson(r, s, 'POST', `${SLIDES}/${encodeURIComponent(id)}:batchUpdate`, { requests });
  return id;
}
