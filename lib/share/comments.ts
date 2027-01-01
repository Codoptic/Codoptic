/**
 * What a visitor on a shared link may write. Plain text only: it is stored as text and shown as text, never as markup, and it is
 * never read by an agent. Pure: no Node imports, so the page can show the same limits.
 */
export const COMMENT_TEXT_MAX = 2000;
export const COMMENT_NAME_MAX = 60;
/** The longest web address a comment may hold. A longer one is refused rather than cut. */
export const COMMENT_LINK_MAX = 500;
export const COMMENT_MAX_COMMENTS = 1000;
export const COMMENTS_PER_MINUTE_ADDRESS = 30;
export const COMMENTS_PER_MINUTE_LINK = 60;

export interface Comment {
  id: string;
  /** The shared board the comment was left on, by its shared id (b1, b2 ...). Unset means the link as a whole. */
  board?: string;
  text: string;
  name: string;
  at: number;
  /** The visitor page's own reference for this comment, so a retry of the same comment is stored once. Never shown. */
  ref?: string;
}

export type CommentCheck = { ok: true; text: string; name: string; board?: string; ref?: string } | { ok: false; message: string };

const REF = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Removes control characters and the direction marks (left-to-right and right-to-left, embeddings, overrides and isolates),
 * which make a word show reversed. Line breaks are kept. Nothing else is changed.
 */
export function plainText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    // Zero-width spaces, word joiners, the byte-order mark and the tag characters hide text, so they are removed everywhere.
    .replace(/[\u200b\u2060\ufeff]|[\u{e0000}-\u{e007f}]/gu, '')
    // A joiner or non-joiner stays only between two letters, marks or pictures: a family emoji, a Persian or a Hindi word.
    .replace(/[\u200c\u200d]/g, (mark, offset: number, whole: string) => {
      const before = Array.from(whole.slice(0, offset)).pop() ?? '';
      const after = Array.from(whole.slice(offset + mark.length)).shift() ?? '';
      return JOINABLE.test(before) && JOINABLE.test(after) ? mark : '';
    })
    .replace(/\r\n?/g, '\n')
    .trim();
}

const JOINABLE = /[\p{L}\p{M}\p{Extended_Pictographic}]/u;

/** Checks a comment the way the server will store it. A refusal says why, in plain words. */
export function checkComment(input: unknown, boards: readonly string[]): CommentCheck {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'That comment could not be read.' };
  const raw = input as Record<string, unknown>;
  if (typeof raw.text !== 'string') return { ok: false, message: 'Write a comment first.' };
  const text = plainText(raw.text);
  if (!text) return { ok: false, message: 'Write a comment first.' };
  if (text.length > COMMENT_TEXT_MAX) return { ok: false, message: `Keep a comment to ${COMMENT_TEXT_MAX.toLocaleString('en-AU')} characters.` };
  const longLink = (text.match(/https?:\/\/\S+/gi) ?? []).find((link) => link.length > COMMENT_LINK_MAX);
  if (longLink) return { ok: false, message: `A web address in a comment can be at most ${COMMENT_LINK_MAX} characters.` };
  const nameRaw = typeof raw.name === 'string' ? plainText(raw.name) : '';
  if (nameRaw.length > COMMENT_NAME_MAX) return { ok: false, message: `Keep a name to ${COMMENT_NAME_MAX} characters.` };
  const board = typeof raw.board === 'string' && boards.includes(raw.board) ? raw.board : undefined;
  const ref = typeof raw.ref === 'string' && REF.test(raw.ref) ? raw.ref : undefined;
  return { ok: true, text, name: nameRaw || 'Visitor', board, ref };
}
