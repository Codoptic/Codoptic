/**
 * Checks an upload by its bytes, not its name: PNG, JPEG, WebP, GIF, SVG (cleaned), WOFF2 and MP4. Pure.
 */
import { readHtml, writeHtml, HtmlError } from './html';
import type { DesignOp } from './types';

export const ASSET_LIMITS = {
  image: 10 * 1024 * 1024,
  svg: 2 * 1024 * 1024,
  font: 2 * 1024 * 1024,
  video: 50 * 1024 * 1024,
} as const;

export interface SniffedAsset {
  kind: 'image' | 'svg' | 'font' | 'video';
  mime: string;
  ext: string;
  w?: number;
  h?: number;
}

const startsWith = (bytes: Uint8Array, sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
const ascii = (bytes: Uint8Array, from: number, to: number) => Buffer.from(bytes.subarray(from, to)).toString('latin1');

function pngSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b.length < 24 || ascii(b, 12, 16) !== 'IHDR') return undefined;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { w: view.getUint32(16), h: view.getUint32(20) };
}

function gifSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b.length < 10) return undefined;
  return { w: b[6]! | (b[7]! << 8), h: b[8]! | (b[9]! << 8) };
}

/** The first frame header of a JPEG, which holds the picture size. */
function jpegSize(b: Uint8Array): { w: number; h: number } | undefined {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1]!;
    const length = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: (b[i + 5]! << 8) | b[i + 6]!, w: (b[i + 7]! << 8) | b[i + 8]! };
    }
    i += 2 + length;
  }
  return undefined;
}

/** What the bytes are, or null when they are none of the allowed kinds. */
export function sniffAsset(bytes: Uint8Array): SniffedAsset | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', mime: 'image/png', ext: 'png', ...pngSize(bytes) };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg', ...jpegSize(bytes) };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return { kind: 'image', mime: 'image/gif', ext: 'gif', ...gifSize(bytes) };
  if (ascii(bytes, 0, 4) === 'wOF2') return { kind: 'font', mime: 'font/woff2', ext: 'woff2' };
  if (ascii(bytes, 4, 8) === 'ftyp') return { kind: 'video', mime: 'video/mp4', ext: 'mp4' };
  const head = ascii(bytes, 0, Math.min(bytes.length, 512)).replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return { kind: 'svg', mime: 'image/svg+xml', ext: 'svg' };
  return null;
}

export function limitFor(kind: SniffedAsset['kind']): number {
  return ASSET_LIMITS[kind];
}

/**
 * An SVG cleaned with the same reader the boards use: only allowed tags and attributes survive, scripts and outside
 * references are dropped. Throws when the file is not an SVG the reader can take.
 */
export function cleanSvg(text: string): { svg: string; dropped: number } {
  const body = text.replace(/^\uFEFF/, '').replace(/<\?xml[^>]*>/i, '').replace(/<!DOCTYPE[^>]*>/i, '');
  let root;
  let dropped;
  try {
    const result = readHtml(body, { idPrefix: 's' });
    root = result.root;
    dropped = result.dropped.length;
  } catch (error) {
    if (error instanceof HtmlError) throw new Error('This SVG is too large to clean.');
    throw error;
  }
  if (root.tag !== 'svg') throw new Error('This file is not an SVG picture.');
  const written = writeHtml(root).replace(/\s+data-cid="[^"]*"/g, '').replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  return { svg: written, dropped };
}

/**
 * The place a picture goes on its board, sent with the picture so both are one change. The element must be an image of the
 * picture being stored. Nothing is sent: an empty header means no place, and the picture is only stored.
 */
export function parsePictureInsert(raw: string | undefined, assetId: string): DesignOp[] {
  if (raw === undefined) return [];
  let body: { board?: unknown; at?: unknown; element?: { tag?: unknown; attrs?: { src?: unknown } } };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error('The place for this picture could not be read.');
  }
  if (typeof body?.board !== 'string' || !body.at || typeof body.at !== 'object' || !body.element) {
    throw new Error('The place for this picture is missing.');
  }
  const el = body.element;
  if (el.tag !== 'img' || el.attrs?.src !== `asset:${assetId}`) throw new Error('The element is not the picture being stored.');
  return [{ op: 'insert', board: body.board, at: body.at as { parent: string; index?: number }, element: el as unknown as Extract<DesignOp, { op: 'insert' }>['element'] }];
}
