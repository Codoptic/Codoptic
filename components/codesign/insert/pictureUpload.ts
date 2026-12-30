/**
 * Sends a picture to the design, with the place it goes on its board, as one change. Browser only: it reads the picture's size
 * from the file and posts it to the design's assets route.
 */
import type { DesignElement } from '@/lib/codesign/types';

export interface PictureInsert {
  board: string;
  at: { parent: string; index: number };
  element: DesignElement;
}

/** A picture id the server accepts: twelve hex digits, chosen here so the place can name it before it is stored. */
export function newAssetId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The picture's own width and height, or undefined when the browser cannot read them (such as an SVG without a size). */
export function naturalSize(file: Blob): Promise<{ w: number; h: number } | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : undefined);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

/** Stores the file and, when given, places it. Returns one plain sentence when the server refuses it. */
export async function sendPicture(designId: string, file: File, assetId: string, place: PictureInsert | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'x-file-name': file.name.replace(/[^\x20-\x7e]/g, '_').slice(0, 120),
    'x-asset-id': assetId,
  };
  // Headers hold plain ASCII only, so the place is sent percent-encoded and read back by the route.
  if (place) headers['x-insert'] = encodeURIComponent(JSON.stringify(place));
  const res = await fetch(`/api/codesign/${designId}/assets`, { method: 'POST', headers, body: file });
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => ({}));
  return { ok: false, error: typeof body.error === 'string' ? body.error : 'That picture could not be added.' };
}
