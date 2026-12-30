/**
 * Heights of slide words, so a slide layout can step its type down before its words run over each other. The counts
 * follow fitSize (0.6 em a character, a line at a time) and the line heights the words are drawn with: a display face
 * takes 1.12 em a line and 0.16 em of padding above and below, a body face 1.32 em a line.
 */
import { fitSize } from '../parts-posters';

/** A display face's line height as drawn, plus the padding words() gives it above and below (0.16 em each side). */
export const DISPLAY_LINE = 1.12;
export const DISPLAY_PAD = 0.32;
/** A body face's line height as drawn. */
export const BODY_LINE = 1.32;

/** How many lines a text takes at a size in a width, counted the way fitSize counts them. */
export function linesOf(text: string, size: number, w: number): number {
  const words_ = text.split(/\s+/).filter(Boolean);
  if (words_.length === 0) return 0;
  const perLine = Math.max(1, Math.floor(w / (size * 0.6)));
  let lines = 1;
  let cur = 0;
  for (const word of words_) {
    const need = cur === 0 ? word.length : cur + 1 + word.length;
    if (need > perLine && cur > 0) {
      lines += 1;
      cur = word.length;
    } else cur = need;
  }
  return lines;
}

/** The height a display-face text takes at a size in a width. */
export function displayHeight(text: string, size: number, w: number): number {
  return linesOf(text, size, w) * size * DISPLAY_LINE + DISPLAY_PAD * size;
}

/** The height a body-face text takes at a size in a width. */
export function bodyHeight(text: string, size: number, w: number): number {
  return linesOf(text, size, w) * size * BODY_LINE;
}

/** The largest size at or under the cap that a display-face text fits in the height and width. */
export function displaySize(text: string, w: number, h: number, cap: number): number {
  return fitSize(text, w, h, cap, DISPLAY_LINE + DISPLAY_PAD);
}

/** The largest size at or under the cap that a body-face text fits in the height and width. */
export function bodySize(text: string, w: number, h: number, cap: number): number {
  return fitSize(text, w, h, cap, BODY_LINE);
}
