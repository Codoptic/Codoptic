/**
 * Pictures put on a board: the checks on a file the person chooses, its size on the board, its alt text, and which board it
 * goes on. Pure, so the rules are tested without a browser. The upload itself is in pictureUpload.ts.
 */
import type { DesignElement } from '@/lib/codesign/types';

/** The picture kinds the design can hold. Matches the server's check on the bytes. */
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']);
/** Same as the server's limit for an image (lib/codesign/assets.ts ASSET_LIMITS.image). */
const PICTURE_LIMIT = 10 * 1024 * 1024;

/** One plain sentence when the file cannot be placed, or null when it can. */
export function checkPictureFile(file: { name: string; type: string; size: number }): string | null {
  if (!PICTURE_TYPES.has(file.type)) return 'That file is not a picture this design can use.';
  if (file.size > PICTURE_LIMIT) return 'That picture is larger than 10 MB.';
  return null;
}

/**
 * The size a picture starts at: its own proportions, no wider than half the board. A picture whose size is not known starts
 * at 320 by 240.
 */
export function pictureSize(natural: { w: number; h: number } | undefined, boardW: number): { w: number; h: number } {
  const maxW = Math.max(1, Math.floor(boardW / 2));
  const base = natural && natural.w > 0 && natural.h > 0 ? natural : { w: 320, h: 240 };
  const w = Math.min(base.w, maxW);
  return { w: Math.round(w), h: Math.max(1, Math.round((w * base.h) / base.w)) };
}

/** The file name in plain words: no folder, no extension, separators turned to spaces. */
export function altFromName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const words = base.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return words || 'Picture';
}

/** An image element of a stored picture, placed absolutely at its size with its alt text. */
export function pictureElement(id: string, assetId: string, alt: string, size: { w: number; h: number }, at: { x: number; y: number }): DesignElement {
  return {
    id,
    tag: 'img',
    style: { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px`, width: `${size.w}px`, height: `${size.h}px`, 'border-radius': 'var(--radius-md, 8px)' },
    attrs: { src: `asset:${assetId}`, alt },
    children: [],
  };
}

/** The board a picture goes on: the one under the pointer, else the one under the middle of the view, else none. */
export function targetBoard<B extends { x: number; y: number; w: number; h: number }>(boards: B[], pointer: { x: number; y: number }, viewCentre: { x: number; y: number }): B | null {
  const under = (p: { x: number; y: number }) => boards.find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) ?? null;
  return under(pointer) ?? under(viewCentre);
}
