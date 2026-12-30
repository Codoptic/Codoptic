/**
 * Serves a file from Tic's folder to the app. The request names a path relative to that folder; anything that leaves it, a link
 * out of it, or a folder is refused. Pictures show inline; every other file, and every SVG or HTML file, is an attachment with a
 * neutral type, so nothing the folder holds runs in the page.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { sniffImage } from '@/lib/media/sniff';

export interface ServedFile {
  status: number;
  headers: Record<string, string>;
  body?: Buffer;
}

const SAFE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cache-control': 'private, max-age=300',
};

/** A Content-Disposition value that fits any header: an ASCII fallback, and the UTF-8 name per RFC 6266 and RFC 5987. */
export function dispositionOf(kind: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${utf8}`;
}

const NOT_FOUND: ServedFile = { status: 404, headers: { ...SAFE_HEADERS, 'content-type': 'text/plain; charset=utf-8' } };

/** The real path of a regular file inside the folder, checked again now. Null for anything else. */
export async function realFileInside(folder: string, rel: string): Promise<string | null> {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return null;
  const root = await realpath(folder).catch(() => null);
  const real = await realpath(path.join(folder, rel)).catch(() => null);
  if (!root || !real || !real.startsWith(root + path.sep)) return null;
  const info = await stat(real).catch(() => null);
  return info?.isFile() ? real : null;
}

export async function serveTicFile(folder: string, rel: string): Promise<ServedFile> {
  const real = await realFileInside(folder, rel);
  if (!real) return NOT_FOUND;
  const bytes = await readFile(real);
  const type = sniffImage(bytes);
  const name = path.basename(real);
  if (type === 'png' || type === 'jpg' || type === 'webp' || type === 'gif') {
    const mime = type === 'png' ? 'image/png' : type === 'jpg' ? 'image/jpeg' : type === 'webp' ? 'image/webp' : 'image/gif';
    return { status: 200, headers: { ...SAFE_HEADERS, 'content-type': mime, 'content-disposition': dispositionOf('inline', name) }, body: bytes };
  }
  return { status: 200, headers: { ...SAFE_HEADERS, 'content-type': 'application/octet-stream', 'content-disposition': dispositionOf('attachment', name) }, body: bytes };
}
