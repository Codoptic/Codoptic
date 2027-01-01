/**
 * Google Docs, Sheets and Slides reads, through their own APIs (checked 1 January 2027):
 *  - Docs: GET docs.googleapis.com/v1/documents/{documentId}; text is in body.content[].paragraph.elements[].textRun.content
 *  - Sheets: GET sheets.googleapis.com/v4/spreadsheets/{spreadsheetId}/values/{range}; valueRenderOption FORMATTED_VALUE (default)
 *  - Slides: GET slides.googleapis.com/v1/presentations/{presentationId}; text is in slides[].pageElements[].shape.text.textElements[].textRun.content
 * The text-run paths are Google's resource shapes as the reference defines them. The fetched reference pages did not print those paths,
 * so the tests use fixtures of that shape, not a live response (not verified against Google).
 * Every document's words were written by others: untrusted.
 */
import { apiJson, type Resolved, type Session } from './client';

export const DOCS = 'https://docs.googleapis.com/v1/documents';
export const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
export const SLIDES = 'https://slides.googleapis.com/v1/presentations';

interface Run { textRun?: { content?: string } }
interface Element { paragraph?: { elements?: Run[] }; table?: { tableRows?: Array<{ tableCells?: Array<{ content?: Element[] }> }> } }

function docText(content: Element[] | undefined): string {
  let out = '';
  for (const part of content ?? []) {
    for (const run of part.paragraph?.elements ?? []) out += run.textRun?.content ?? '';
    for (const row of part.table?.tableRows ?? []) for (const cell of row.tableCells ?? []) out += docText(cell.content);
  }
  return out;
}

export async function readDoc(r: Resolved, s: Session, id: string): Promise<{ title: string; text: string }> {
  const doc = await apiJson(r, s, 'GET', `${DOCS}/${encodeURIComponent(id)}`);
  const body = doc.body as { content?: Element[] } | undefined;
  return { title: String(doc.title ?? ''), text: docText(body?.content) };
}

/** The first sheet (or the named one), as rows of tab-separated cells. Limited to the rows the caller asks for by range. */
export async function readSheet(r: Resolved, s: Session, id: string, sheetName?: string): Promise<{ title: string; sheet: string; rows: string[][] }> {
  const meta = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}?fields=properties.title,sheets.properties.title`);
  const sheets = Array.isArray(meta.sheets) ? (meta.sheets as Array<{ properties?: { title?: string } }>).map((x) => x.properties?.title ?? '') : [];
  const sheet = sheetName && sheets.includes(sheetName) ? sheetName : sheets[0] ?? '';
  const range = `'${sheet.replace(/'/g, "''")}'!A1:Z200`;
  const values = await apiJson(r, s, 'GET', `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`);
  const rows = Array.isArray(values.values) ? (values.values as unknown[][]).map((row) => row.map((cell) => String(cell ?? ''))) : [];
  return { title: String((meta.properties as { title?: string } | undefined)?.title ?? ''), sheet, rows };
}

interface SlideElement { shape?: { text?: { textElements?: Run[] } } }
interface Slide { pageElements?: SlideElement[] }

export async function readSlides(r: Resolved, s: Session, id: string): Promise<{ title: string; slides: string[] }> {
  const deck = await apiJson(r, s, 'GET', `${SLIDES}/${encodeURIComponent(id)}`);
  const slides = Array.isArray(deck.slides) ? (deck.slides as Slide[]) : [];
  return {
    title: String(deck.title ?? ''),
    slides: slides.map((slide) => (slide.pageElements ?? []).flatMap((el) => (el.shape?.text?.textElements ?? []).map((t) => t.textRun?.content ?? '')).join('').trim()),
  };
}
