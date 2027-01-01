/**
 * Makes Docs, Slides and Sheets files from Codoptic's own document engine (lib/documents): a real Word, PowerPoint or Excel file is
 * built from the content model, then uploaded to Drive and converted to the Google type (A4). Headings, lists, tables, themes, numbers
 * and formulas come from the engine. Drive's conversion on upload is the step that makes the Google file.
 *
 * Scope: the file is created by Codoptic, so drive.file covers it (Google's Drive upload page; read 1 January 2027 by the builder, not
 * re-read for this change). No file is written to disk: the bytes go straight to Drive.
 */
import { randomBytes } from 'node:crypto';
import { encode, MIME, type FileKind } from '../documents';
import { THEME_NAMES } from '../documents/themes';
import { validateDocument, type DocumentModel, type Cell } from '../documents/model';
import { accessToken, apiMessage, send, unknownOutcome, GoogleError, type Resolved, type Session } from './client';

export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink';

/** The Google type a converted upload becomes. */
export const GOOGLE_TYPE: Record<FileKind, string> = {
  docx: 'application/vnd.google-apps.document',
  pptx: 'application/vnd.google-apps.presentation',
  xlsx: 'application/vnd.google-apps.spreadsheet',
};

/** A number written as text ("1200", "-3.5") is a number, so sums work; everything else stays text, and a leading "=" is text. */
export function cellFrom(raw: string): Cell {
  const trimmed = raw.trim();
  // A leading zero (a phone number, a post code) or more than 15 digits (an account or card) is a name made of digits, not an amount.
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(trimmed) && trimmed.replace(/\D/g, '').length <= 15) return Number(trimmed);
  return raw;
}

/**
 * What a make call may add to the simple input, in the engine's own shape (the make_document tool's): a theme, pages with blocks
 * (headings, lists, tables, quotes, stats, charts), and for a sheet several sheets. Pictures are not taken here: a picture needs a
 * file in the project, and a Google file has none to come from (refused by buildFile).
 */
export interface EngineExtra { theme?: string; pages?: unknown[]; sheets?: unknown[] }

/** A cell the person asked to be a formula: the engine's own form, { formula: "SUM(B2:B3)" }. Text that starts with = is text. */
export type SheetCell = string | number | { formula: string };

/** The engine's theme for a file: the one asked for, or the first theme. */
function themeOf(extra: EngineExtra): string {
  return extra.theme ?? THEME_NAMES[0] ?? 'plain';
}

/** The engine's model for a report (Word): the simple paragraphs (first), then any pages the call adds. */
export function reportModel(title: string, paragraphs: string[], extra: EngineExtra = {}): unknown {
  const first = paragraphs.filter((p) => p.length).map((text) => ({ type: 'text', text }));
  const pages = [...(first.length ? [{ blocks: first }] : []), ...(extra.pages ?? [])];
  return { kind: 'report', title, theme: themeOf(extra), pages };
}

/** The engine's model for a deck (Slides): one slide per entry, then any pages the call adds. */
export function deckModel(title: string, slides: string[], extra: EngineExtra = {}): unknown {
  const pages = [...slides.map((text) => ({ layout: 'content', blocks: [{ type: 'text', text }] })), ...(extra.pages ?? [])];
  return { kind: 'deck', title, theme: themeOf(extra), pages };
}

/**
 * The engine's model for a workbook (Sheets). Rows make the first sheet: the first row is its header, numbers in the other rows are
 * numbers. Further sheets come from the call. A formula is { formula } and is written as a formula.
 */
export function sheetModel(title: string, rows: SheetCell[][] | undefined, extra: EngineExtra = {}): unknown {
  const sheets: unknown[] = [];
  if (rows && rows.length) {
    const [header = [], ...body] = rows;
    const columns = header.map((name) => ({ header: typeof name === 'string' && name ? name : ' ' }));
    const width = Math.max(columns.length, 1);
    const data = body.map((row) => Array.from({ length: width }, (_, i) => sheetCell(row[i] ?? '')));
    sheets.push({ name: 'Sheet1', columns: columns.length ? columns : [{ header: ' ' }], rows: data });
  }
  sheets.push(...(extra.sheets ?? []));
  return { kind: 'sheet', title, theme: themeOf(extra), sheets };
}

/** A cell from the call: a formula object stays a formula; other text or a number goes through cellFrom. */
export function sheetCell(raw: SheetCell): SheetCell {
  if (typeof raw === 'number' || typeof raw === 'object') return raw;
  return cellFrom(raw);
}

/** Builds the file from the engine. Returns the errors the engine gives when the content is not a valid model. */
export async function buildFile(input: unknown): Promise<{ ok: true; kind: FileKind; bytes: Buffer } | { ok: false; errors: string[] }> {
  const pictures = findPictures(input);
  if (pictures.length) return { ok: false, errors: [`a picture cannot go into a Google file from here (${pictures.slice(0, 3).join(', ')}): take the picture block out`] };
  const valid = validateDocument(input);
  if (!valid.ok) return { ok: false, errors: valid.errors };
  const model: DocumentModel = valid.document;
  const { kind, bytes } = await encode(model, new Map());
  return { ok: true, kind, bytes };
}

/** The picture blocks of a model, by their paths: a picture needs a file in the project, which these tools do not have. */
function findPictures(input: unknown): string[] {
  const found: string[] = [];
  const visit = (blocks: unknown) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'image') found.push(String((block as { path?: unknown }).path ?? 'picture'));
  };
  const pages = (input as { pages?: unknown })?.pages;
  if (Array.isArray(pages)) for (const page of pages) visit((page as { blocks?: unknown; aside?: unknown })?.blocks);
  return found;
}

/** Uploads the bytes to Drive as the Google type, so the file is converted on arrival. Returns its id and link. */
export async function uploadConverted(r: Resolved, s: Session, name: string, kind: FileKind, bytes: Buffer): Promise<{ id: string; link: string }> {
  const boundary = `codoptic${randomBytes(12).toString('hex')}`;
  const meta = JSON.stringify({ name, mimeType: GOOGLE_TYPE[kind] });
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${MIME[kind]}\r\n\r\n`;
  const body = Buffer.concat([Buffer.from(head, 'utf8'), bytes, Buffer.from(`\r\n--${boundary}--`, 'utf8')]);
  const token = await accessToken(r, s);
  const { status, text } = await send(r, DRIVE_UPLOAD, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/related; boundary=${boundary}` },
    body: new Uint8Array(body),
  });
  if (status >= 500) throw unknownOutcome(DRIVE_UPLOAD);
  if (status < 200 || status >= 300) throw new GoogleError('google', apiMessage(status));
  const created = JSON.parse(text || '{}') as { id?: string; webViewLink?: string };
  const id = String(created.id ?? '');
  const link = created.webViewLink ?? `https://drive.google.com/file/d/${id}/view`;
  return { id, link };
}

/**
 * Builds the file and uploads it as one step. If the build fails nothing is uploaded; if the upload fails nothing exists yet. The
 * answer carries the link, so a retry never makes a second file the person did not see (A5).
 */
export async function makeFromEngine(r: Resolved, s: Session, name: string, model: unknown): Promise<{ id: string; link: string }> {
  const built = await buildFile(model);
  if (!built.ok) throw new GoogleError('model', `Codoptic could not build that file: ${built.errors.slice(0, 3).join('; ')}`);
  return uploadConverted(r, s, name, built.kind, built.bytes);
}
