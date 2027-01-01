/**
 * Google Drive calls (Drive API v3; checked 1 January 2027 at developers.google.com/workspace/drive/api/reference/rest/v3/files).
 * Search uses fullText, which needs a read scope. Export covers Google's own document types; plain text and JSON files are read directly.
 * File names and text were written by others: untrusted.
 */
import { api, apiJson, type Resolved, type Session } from './client';

export const DRIVE = 'https://www.googleapis.com/drive/v3/files';

export const EXPORT_AS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
};

export interface DriveFile { id: string; name: string; mimeType: string; modifiedTime: string }

export async function searchFiles(r: Resolved, s: Session, words: string): Promise<DriveFile[]> {
  const escaped = words.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const query = new URLSearchParams({ q: `fullText contains '${escaped}' and trashed = false`, pageSize: '10', fields: 'files(id,name,mimeType,modifiedTime)' });
  const list = await apiJson(r, s, 'GET', `${DRIVE}?${query}`);
  const files = Array.isArray(list.files) ? (list.files as Array<Record<string, unknown>>) : [];
  return files.map((f) => ({ id: String(f.id ?? ''), name: String(f.name ?? ''), mimeType: String(f.mimeType ?? ''), modifiedTime: String(f.modifiedTime ?? '') }));
}

/** The file's name and text, or undefined when Codoptic cannot read this kind of file as text. */
export async function readFileText(r: Resolved, s: Session, id: string): Promise<{ name: string; text: string } | undefined> {
  const safe = encodeURIComponent(id);
  const meta = await apiJson(r, s, 'GET', `${DRIVE}/${safe}?fields=id,name,mimeType`);
  const mime = String(meta.mimeType ?? '');
  const exported = EXPORT_AS[mime];
  let text: string;
  if (exported) text = await api(r, s, 'GET', `${DRIVE}/${safe}/export?${new URLSearchParams({ mimeType: exported })}`);
  else if (mime.startsWith('text/') || mime === 'application/json') text = await api(r, s, 'GET', `${DRIVE}/${safe}?alt=media`);
  else return undefined;
  return { name: String(meta.name ?? ''), text };
}
