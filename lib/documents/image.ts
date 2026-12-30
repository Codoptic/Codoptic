/**
 * Reads the pixel size of a PNG or JPEG from its header. Only these two formats are accepted, so no image parser
 * is needed and no third-party code runs on untrusted files.
 */
import { readFile } from 'node:fs/promises';

export interface PictureInfo {
  type: 'png' | 'jpg';
  width: number;
  height: number;
  data: Buffer;
}

export function pictureSize(data: Buffer): { type: 'png' | 'jpg'; width: number; height: number } | undefined {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47 && data.toString('ascii', 12, 16) === 'IHDR')
    return { type: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) return undefined;
      const marker = data[i + 1] ?? 0;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'jpg', height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
      }
      i += 2 + data.readUInt16BE(i + 2);
    }
  }
  return undefined;
}

/** Loads a picture file if it is a real PNG or JPEG, else returns the reason. */
export async function loadPicture(filePath: string, maxBytes = 10 * 1024 * 1024): Promise<PictureInfo | { error: string }> {
  const data = await readFile(filePath).catch(() => undefined);
  if (!data) return { error: 'the picture file cannot be read' };
  if (data.length > maxBytes) return { error: 'the picture is larger than 10 MB' };
  const size = pictureSize(data);
  if (!size || size.width <= 0 || size.height <= 0) return { error: 'the file is not a PNG or JPEG picture' };
  return { ...size, data };
}

/** Fits a picture of this pixel size inside a box, keeping its shape. */
export function fitInside(pxW: number, pxH: number, boxW: number, boxH: number): { w: number; h: number } {
  const scale = Math.min(boxW / pxW, boxH / pxH);
  return { w: pxW * scale, h: pxH * scale };
}
