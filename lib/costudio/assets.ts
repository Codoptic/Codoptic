/**
 * Checks an uploaded file by its bytes, never its name: a picture, a sound or a clip. Pictures use lib/media/sniff.ts so the
 * same rule holds as for the picture jobs. Pure: the store writes the file once this says it is allowed.
 */
import { sniffImage } from '@/lib/media/sniff';

export type AssetKind = 'picture' | 'sound' | 'clip';

export const ASSET_LIMITS = {
  picture: 10 * 1024 * 1024,
  sound: 50 * 1024 * 1024,
  clip: 250 * 1024 * 1024,
} as const;

export type AssetCheck = { ok: true; kind: AssetKind; ext: string; mime: string } | { ok: false; reason: string };

const ascii = (bytes: Uint8Array, from: number, to: number) => Buffer.from(bytes.subarray(from, to)).toString('latin1');

const PICTURE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const WORDS: Record<AssetKind, string> = {
  picture: 'That file is not a picture. Use a PNG, JPEG, WebP or GIF.',
  sound: 'That file is not a sound. Use an MP3, M4A or WAV.',
  clip: 'That file is not a video. Use an MP4, MOV or WebM.',
};

/** The kind of file the bytes are, when it is one of the kind asked for. */
function sniffKind(kind: AssetKind, bytes: Uint8Array): { ext: string; mime: string } | null {
  if (kind === 'picture') {
    const type = sniffImage(bytes);
    return type ? { ext: type, mime: PICTURE_MIME[type]! } : null;
  }
  if (kind === 'sound') {
    if (ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return { ext: 'mp3', mime: 'audio/mpeg' };
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WAVE') return { ext: 'wav', mime: 'audio/wav' };
    if (ascii(bytes, 4, 8) === 'ftyp' && ascii(bytes, 8, 12) === 'M4A ') return { ext: 'm4a', mime: 'audio/mp4' };
    return null;
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return { ext: 'webm', mime: 'video/webm' };
  if (ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (brand === 'qt  ') return { ext: 'mov', mime: 'video/quicktime' };
    if (brand === 'M4A ') return null;
    return { ext: 'mp4', mime: 'video/mp4' };
  }
  return null;
}

export function checkAsset(kind: AssetKind, bytes: Uint8Array): AssetCheck {
  if (bytes.byteLength === 0) return { ok: false, reason: 'The file is empty.' };
  const limit = ASSET_LIMITS[kind];
  if (bytes.byteLength > limit) return { ok: false, reason: `A ${kind} can be at most ${limit / (1024 * 1024)} MB.` };
  const type = sniffKind(kind, bytes);
  if (!type) return { ok: false, reason: WORDS[kind] };
  return { ok: true, kind, ext: type.ext, mime: type.mime };
}
