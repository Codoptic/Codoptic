import { z } from 'zod';
import type { ChatMessage, ToolImage } from '@/lib/agent/providers/types';

/** Pictures a person may attach to one prompt. */
export const PICTURE_MAX_COUNT = 5;
/** Decoded bytes for one picture after the browser has shrunk it. The browser aims well under this. */
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
/** The largest base64 text one picture can be; checked before decoding so a huge string is never decoded. */
export const PICTURE_MAX_BASE64_CHARS = Math.ceil(PICTURE_MAX_BYTES / 3) * 4;

export type PictureMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/**
 * The picture type from its first bytes, never from a claimed type or a file name. SVG is not on the list: it is a
 * document that can carry script, so it is refused whatever it claims to be.
 */
export function sniffPictureType(bytes: Uint8Array): PictureMediaType | null {
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  if (bytes.length > 8 && bytes[0] === 0x89 && ascii(1, 3) === 'PNG') return 'image/png';
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.length > 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** Strict base64: no data-URL prefix, no whitespace, whole groups of four. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const PICTURE_TOO_LARGE = 'A picture is too large after shrinking. Use a smaller picture.';

/** One picture as the browser sends it. The claimed type is read but never trusted: the server sniffs the bytes. */
export const PictureUploadSchema = z
  .object({
    name: z.string().max(160).optional(),
    mediaType: z.string().max(60).optional(),
    data: z.string().min(1).max(PICTURE_MAX_BASE64_CHARS, PICTURE_TOO_LARGE),
  })
  .transform((value, ctx): ToolImage => {
    if (value.data.length % 4 !== 0 || !BASE64.test(value.data)) {
      ctx.addIssue({ code: 'custom', message: 'A picture is not valid base64 image data.', input: value.name });
      return z.NEVER;
    }
    const bytes = Buffer.from(value.data, 'base64');
    if (bytes.length > PICTURE_MAX_BYTES) {
      ctx.addIssue({ code: 'custom', message: PICTURE_TOO_LARGE, input: value.name });
      return z.NEVER;
    }
    const mediaType = sniffPictureType(bytes);
    if (!mediaType) {
      ctx.addIssue({ code: 'custom', message: 'Only PNG, JPEG, WebP and GIF pictures can be sent. SVG and other files are refused.', input: value.name });
      return z.NEVER;
    }
    return { mediaType, data: value.data };
  });

export const PicturesSchema = z.array(PictureUploadSchema).max(PICTURE_MAX_COUNT, `Attach at most ${PICTURE_MAX_COUNT} pictures to one message.`);

/** The note that replaces pictures kept out of a saved or compacted thread, so the text still says they were there. */
export function pictureOmittedNote(count: number): string {
  return `[${count} picture${count === 1 ? '' : 's'} from this message ${count === 1 ? 'was' : 'were'} removed from the saved conversation to keep it small.]`;
}

/**
 * A copy of a message with its picture bytes taken out. The text says how many were there, so the model and a reader
 * of the saved thread both know a picture existed. A message with no pictures comes back unchanged.
 */
export function withoutUserPictures(message: ChatMessage): ChatMessage {
  if (!message.images?.length) return message;
  const { images, ...rest } = message;
  return { ...rest, content: `${message.content}\n\n${pictureOmittedNote(images.length)}` };
}
