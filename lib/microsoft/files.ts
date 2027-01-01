/**
 * OneDrive and SharePoint files through Microsoft Graph (drive items). OneDrive is /me/drive; a SharePoint site is /sites/{id}/drive,
 * where the site id comes from a search (Sites.Read.All, no administrator, per the permissions reference, 24 December 2026).
 *
 * Reads return text: plain text as it is; Word, Excel, PowerPoint and PDF through lib/documents (the same reader Google's part uses).
 * A new file is created only if the name is free (conflictBehavior=fail). An overwrite sends the version tag (eTag) the person read, so a
 * file changed meanwhile is not overwritten (412).
 */
import { readDocumentBytes } from '../documents/read';
import { GRAPH, call, download, callJson, pages, safeId, MicrosoftError, type Resolved, type Session } from './client';

export const READ_BYTES_LIMIT = 20 * 1024 * 1024;
/** A new or overwritten text file is at most this long (characters). */
export const WRITE_LIMIT = 1_000_000;
const TEXT_EXT = /\.(txt|md|csv|json|log)$/i;

export interface FileHit { id: string; name: string; size: number; modified: string; folder: string; site?: string }

/** The folder an item sits in, in words: the part of Graph's path after the drive's root. The top of the drive is named so. */
export function folderOf(item: Record<string, unknown>): string {
  const path = String((item.parentReference as { path?: unknown } | undefined)?.path ?? '');
  const inside = path.includes('root:') ? path.slice(path.indexOf('root:') + 5) : '';
  return inside && inside !== '/' ? inside.replace(/^\//, '') : 'the top folder';
}

/** The drive a call works in: a SharePoint site's drive when a site id is given, otherwise the person's OneDrive. */
export function driveBase(site?: string): string {
  return site ? `${GRAPH}/sites/${safeId(site, 'site id')}/drive` : `${GRAPH}/me/drive`;
}

/** A file name for one item: no path parts and no characters Windows and SharePoint refuse. */
export function checkName(name: string): string {
  if (!/^[^\\/:*?"<>|#%\u0000-\u001f]{1,200}$/.test(name) || name === '.' || name === '..') throw new MicrosoftError('input', 'Give a plain file name, without slashes or these characters: \\ : * ? " < > | # %.');
  return name;
}

export async function searchFiles(r: Resolved, s: Session, base: string, words: string): Promise<FileHit[]> {
  const q = encodeURIComponent(words.replace(/'/g, "''"));
  const { items } = await pages(r, s, `${base}/root/search(q='${q}')?$top=10&$select=id,name,size,lastModifiedDateTime,parentReference`, {}, 1);
  return items.map((i) => ({ id: String(i.id ?? ''), name: String(i.name ?? ''), size: Number(i.size ?? 0), modified: String(i.lastModifiedDateTime ?? ''), folder: folderOf(i) }));
}

export async function searchSites(r: Resolved, s: Session, words: string): Promise<Array<{ id: string; name: string; url: string }>> {
  const { items } = await pages(r, s, `${GRAPH}/sites?${new URLSearchParams({ search: words, $top: '10' })}`, {}, 1);
  return items.map((i) => ({ id: String(i.id ?? ''), name: String(i.displayName ?? i.name ?? ''), url: String(i.webUrl ?? '') }));
}

/** A file's name and folder by its id, without reading it: what the person is asked about. */
export async function fileName(r: Resolved, s: Session, base: string, id: string): Promise<{ name: string; folder: string }> {
  const meta = await callJson(r, s, `${base}/items/${safeId(id, 'file id')}?$select=id,name,parentReference`);
  return { name: String(meta.name ?? '') || 'a file with no name', folder: folderOf(meta) };
}

export interface FileText { name: string; etag: string; text: string; notes: string[]; folder: string }

/** The text of one file, with its version tag. Refused above the byte limit before any download. */
export async function readFile(r: Resolved, s: Session, base: string, id: string): Promise<FileText | { refused: string }> {
  const meta = await callJson(r, s, `${base}/items/${safeId(id, 'file id')}?$select=id,name,size,eTag,file,parentReference`);
  const name = String(meta.name ?? '');
  const size = Number(meta.size ?? 0);
  const etag = String(meta['@odata.etag'] ?? meta.eTag ?? '');
  if (size > READ_BYTES_LIMIT) return { refused: `the file is larger than ${READ_BYTES_LIMIT >> 20} MB.` };
  const bytes = await download(r, s, `${base}/items/${safeId(id, 'file id')}/content`);
  const folder = folderOf(meta);
  if (TEXT_EXT.test(name)) return { name, etag, text: bytes.toString('utf8'), notes: [], folder };
  const read = await readDocumentBytes(bytes, name);
  if (!read.ok) return { refused: read.reason };
  return { name, etag, text: read.text, notes: read.notes, folder };
}

/** Creates a new text file in the drive root, only if the name is free. Returns the new item's id. */
export async function writeNew(r: Resolved, s: Session, base: string, name: string, text: string): Promise<string> {
  checkName(name);
  if (text.length > WRITE_LIMIT) throw new MicrosoftError('input', `The text is longer than ${WRITE_LIMIT} characters.`);
  const url = `${base}/root:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=fail`;
  const res = await call(r, s, url, { method: 'PUT', raw: text, headers: { 'content-type': 'text/plain; charset=utf-8' }, allow: [409] });
  if (res.status === 409) throw new MicrosoftError('exists', 'A file with that name already exists. Nothing was changed.');
  return String((JSON.parse(res.text || '{}') as { id?: string }).id ?? '');
}

/** Overwrites a file only when it is still the version the person read. A changed file gives 412 and nothing is written. */
export async function overwrite(r: Resolved, s: Session, base: string, id: string, etag: string, text: string): Promise<void> {
  if (!etag) throw new MicrosoftError('input', 'Read the file again first, so its version is known.');
  if (text.length > WRITE_LIMIT) throw new MicrosoftError('input', `The text is longer than ${WRITE_LIMIT} characters.`);
  await call(r, s, `${base}/items/${safeId(id, 'file id')}/content`, { method: 'PUT', raw: text, headers: { 'content-type': 'text/plain; charset=utf-8', 'if-match': etag } });
}
