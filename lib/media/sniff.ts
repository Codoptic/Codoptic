import type { OutputFormat } from './types';

export const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const MAX_REFERENCES = 8;

export type SniffedType = 'png' | 'jpg' | 'webp' | 'gif';

/** The picture type from its first bytes. Never from a file name. Null when the bytes are not a known picture. */
export function sniffImage(bytes: Uint8Array): SniffedType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) return 'gif';
  return null;
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...bytes.slice(from, to));
}

/** The output the job keeps: only the three formats a person can open everywhere. */
export function outputFormatOf(bytes: Uint8Array): OutputFormat | null {
  const type = sniffImage(bytes);
  return type === 'gif' ? null : type;
}

export const EXTENSION: Record<OutputFormat, string> = { png: 'png', jpg: 'jpg', webp: 'webp' };
export const MIME: Record<OutputFormat, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
