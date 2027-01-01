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

/** The engine's model for a report (Word): one text block per paragraph. */
export function reportModel(title: string, paragraphs: string[]): unknown {
  return { kind: 'report', title, theme: THEME_NAMES[0], pages: [{ blocks: paragraphs.filter((p) => p.length).map((text) => ({ type: 'text', text })) }] };
}

/** The engine's model for a deck (Slides): one slide per entry, its text in the body of the slide. */
export function deckModel(title: string, slides: string[]): unknown {
  return { kind: 'deck', title, theme: THEME_NAMES[0], pages: slides.map((text) => ({ layout: 'content', blocks: [{ type: 'text', text }] })) };
}

/** The engine's model for a workbook (Sheets). The first row is the header; numbers in the other rows are numbers. */
export function sheetModel(title: string, rows: string[][]): unknown {
  const [header = [], ...body] = rows;
  const columns = header.map((name) => ({ header: name || ' ' }));
  const width = Math.max(columns.length, 1);
  const data = body.map((row) => Array.from({ length: width }, (_, i) => cellFrom(row[i] ?? '')));
  return { kind: 'sheet', title, theme: THEME_NAMES[0], sheets: [{ name: 'Sheet1', columns: columns.length ? columns : [{ header: ' ' }], rows: data }] };
}

/** Builds the file from the engine. Returns the errors the engine gives when the content is not a valid model. */
export async function buildFile(input: unknown): Promise<{ ok: true; kind: FileKind; bytes: Buffer } | { ok: false; errors: string[] }> {
  const valid = validateDocument(input);
  if (!valid.ok) return { ok: false, errors: valid.errors };
  const model: DocumentModel = valid.document;
  const { kind, bytes } = await encode(model, new Map());
  return { ok: true, kind, bytes };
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
