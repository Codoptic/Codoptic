/**
 * Fits one poster page on its paper. Tries, in order: smaller gaps; body text in small steps down to a floor (14 pt on A4,
 * scaled with the paper); then two columns under the title. When nothing fits, names the block to shorten and about how
 * many words over it is. Only the layout's own numbers are used: box bottoms against the page and the band.
 */
import type { Page } from './model';
import type { PosterFormat } from './model';
import { posterBoxes, posterSize, boxProblems, tableColumns, type Box, type PosterOptions } from './layout';
import type { Theme } from './themes';

export const POSTER_FLOOR_PT = 14;

/** The paper of a flyer that names none: A4 upright, as the checks assume. */
export const FLYER_PAPER: PosterFormat = { size: 'A4', orientation: 'portrait' };

export interface PosterFit {
  boxes: Box[];
  fits: boolean;
  /** The variant that was used, for the reply. */
  variant: string;
  /** When nothing fits: the block to shorten and about how many words over it is. */
  over?: { block: number; text: string; words: number };
}

/** The lowest a box may go: above the date band when there is one, else above the bottom margin. */
function limitFor(format: PosterFormat, h: number): number {
  return format.date || format.place ? h - 1.5 - 0.1 : h - 0.5;
}

function bottomOf(boxes: Box[]): number {
  return Math.max(0, ...boxes.filter((b) => b.role !== 'panel').map((b) => b.y + b.h));
}

/** The variants to try, most faithful first. The text steps keep the floor. */
function variants(theme: Theme, scale: number): { name: string; opts: PosterOptions }[] {
  const base = (theme.scale.body + 2) * scale;
  const kMin = Math.min(1, POSTER_FLOOR_PT * scale / base);
  const steps: number[] = [];
  for (let k = 1; k >= kMin - 1e-9; k -= 0.05) steps.push(Math.max(k, kMin));
  if (steps[steps.length - 1] !== kMin) steps.push(kMin);
  const out: { name: string; opts: PosterOptions }[] = [];
  for (const gap of [1, 0.6]) for (const text of steps.slice(0, 1)) out.push({ name: `gap ${gap}`, opts: { gap, text } });
  for (const text of steps.slice(1)) out.push({ name: `text ${text.toFixed(2)}`, opts: { gap: 0.6, text } });
  // Two columns, with the title smaller in each step: a tight page gives up title height before it gives up a line.
  for (const title of [1, 0.8, 0.65]) for (const text of steps) out.push({ name: title === 1 ? `two columns, text ${text.toFixed(2)}` : `two columns, title ${title}, text ${text.toFixed(2)}`, opts: { gap: 0.6, text, columns: 2, title } });
  // Last, a smaller date line: about one and a half times the body, so still the largest words after the title.
  for (const text of steps) out.push({ name: `two columns, title 0.65, date 0.75, text ${text.toFixed(2)}`, opts: { gap: 0.6, text, columns: 2, title: 0.65, lead: 0.75 } });
  return out;
}

export function fitPoster(page: Page, theme: Theme, format: PosterFormat): PosterFit {
  const { scale } = posterSize(format);
  let last: PosterFit | undefined;
  /** The first variant that fits but breaks a word in a table: used when no variant keeps every word whole. */
  let broken: PosterFit | undefined;
  for (const v of variants(theme, scale)) {
    const { w, h, boxes } = posterBoxes(page, theme, format, v.opts);
    const limit = limitFor(format, h);
    const problems = boxProblems(boxes, w, h);
    // A table whose longest words do not fit its columns would break them in the middle, so the next variant is tried.
    const wordsBreak = boxes.some((b) => {
      const block = b.block === undefined ? undefined : page.blocks[b.block];
      return block?.type === 'table' && !tableColumns(block, b.w, b.size).fits;
    });
    const fits = problems.length === 0 && bottomOf(boxes) <= limit;
    last = { boxes, fits, variant: v.name };
    if (fits && !wordsBreak) return last;
    if (fits) broken ??= last;
  }
  if (broken) return broken;
  // Nothing fits: name the body block that runs furthest past the limit, with about how many words to cut.
  const { h, boxes } = posterBoxes(page, theme, format, { gap: 0.6, text: POSTER_FLOOR_PT * scale / ((theme.scale.body + 2) * scale), columns: 2 });
  const limit = limitFor(format, h);
  const worst = boxes.filter((b) => b.block !== undefined && b.role !== 'panel' && b.role !== 'title' && b.y + b.h > limit).sort((a, b) => b.y + b.h - (a.y + a.h))[0];
  const perLine = Math.max(1, Math.floor(((posterSize(format).w - 1.6) * 72) / (Math.max(1, worst?.size ?? 14) * 0.6)));
  const overInches = worst ? worst.y + worst.h - limit : 0;
  const linesOver = Math.ceil(overInches / ((worst?.size ?? 14) * 1.2 / 72));
  const words = worst ? Math.max(1, linesOver * Math.max(1, Math.floor(perLine / 6))) : 0;
  return { ...last!, fits: false, boxes, over: worst ? { block: worst.block!, text: worst.text.replace(/\s+/g, ' ').slice(0, 40), words } : undefined };
}
