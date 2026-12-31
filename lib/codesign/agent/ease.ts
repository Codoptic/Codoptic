/**
 * Keeps a change the person asked for, as far as it really fits. "Make the date bigger" can grow the date past its card; the
 * board is then not redrawn, and the size does not go back: the largest size between the old and the asked one that draws with
 * no fault is used. Words made longer step down in size the same way. Everything else on the board stays as it is.
 */
import type { Board, DesignElement } from '../types';

/** How far a line may shrink when its words, not its size, were what changed. */
const REWORDED_FLOOR = 0.7;
const TRIES = 5;

export interface SizeRange { id: string; from: number; to: number; words: string }

const px = (el: DesignElement): number | undefined => {
  const m = /^([\d.]+)px$/.exec(String(el.style['font-size'] ?? '').trim());
  return m ? Number(m[1]) : undefined;
};
const wordsOf = (el: DesignElement): string => el.children.map((c) => ('tag' in c ? wordsOf(c) : c.text)).join(' ').replace(/\s+/g, ' ').trim();

function byId(root: DesignElement, out = new Map<string, DesignElement>()): Map<string, DesignElement> {
  out.set(root.id, root);
  for (const c of root.children) if ('tag' in c) byId(c, out);
  return out;
}

/** The elements the request made bigger, with the size before and the size asked for. */
export function grownIn(before: Board, after: Board): SizeRange[] {
  const was = byId(before.root);
  return [...byId(after.root)].flatMap(([id, el]) => {
    const old = was.get(id);
    const from = old && px(old);
    const to = px(el);
    return from && to && to > from ? [{ id, from, to, words: wordsOf(el) }] : [];
  });
}

/** The elements whose words the request changed, with room to shrink. One made bigger as well counts as made bigger. */
export function rewordedIn(before: Board, after: Board): SizeRange[] {
  const was = byId(before.root);
  const own = (el: DesignElement) => el.children.map((c) => ('tag' in c ? '' : c.text)).join('');
  return [...byId(after.root)].flatMap(([id, el]) => {
    const to = px(el);
    const old = was.get(id);
    return to && old && own(old) !== own(el) && !((px(old) ?? to) < to) ? [{ id, from: to * REWORDED_FLOOR, to, words: wordsOf(el) }] : [];
  });
}

/** The size an element has now, or undefined when it is gone or has none of its own. */
export function sizeOf(board: Board, id: string): number | undefined {
  const el = byId(board.root).get(id);
  return el && px(el);
}

function withSizes(board: Board, ranges: SizeRange[], t: number): Board {
  const next = structuredClone(board);
  const all = byId(next.root);
  for (const r of ranges) all.get(r.id)!.style['font-size'] = `${Math.round((r.from + (r.to - r.from) * t) * 10) / 10}px`;
  return next;
}

/** The same board with rows that take the height their words need, so one part can grow and the others give way. */
export function withRoom(board: Board): Board {
  const next = structuredClone(board);
  for (const el of byId(next.root).values()) {
    const rows = el.style['grid-template-rows'];
    if (typeof rows === 'string') el.style['grid-template-rows'] = rows.replace(/minmax\(\s*0(?:px)?\s*,/g, 'minmax(min-content,').replace(/(^|\s)([\d.]+fr)(?=\s|$)/g, '$1minmax(min-content, $2)');
  }
  return next;
}

/** The board with those elements back at the size they had. */
export const withOldSizes = (board: Board, ranges: SizeRange[]): Board => withSizes(board, ranges, 0);

async function search(board: Board, ranges: SizeRange[], fits: (board: Board) => Promise<boolean>): Promise<{ board: Board; t: number } | undefined> {
  if (await fits(withSizes(board, ranges, 1))) return { board: withSizes(board, ranges, 1), t: 1 };
  let lo = 0;
  let hi = 1;
  let best: { board: Board; t: number } | undefined;
  for (let i = 0; i < TRIES; i += 1) {
    const t = (lo + hi) / 2;
    const trial = withSizes(board, ranges, t);
    if (await fits(trial)) {
      best = { board: trial, t };
      lo = t;
    } else hi = t;
  }
  return best;
}

/**
 * The board with those elements as large as fits. When less than half of the growth fits as the board is, its rows are let grow
 * too, and that is used if it gives more. Undefined when not even a little growth draws with no fault.
 */
export async function largestThatFits(board: Board, ranges: SizeRange[], fits: (board: Board) => Promise<boolean>): Promise<Board | undefined> {
  if (!ranges.length) return undefined;
  const plain = await search(board, ranges, fits);
  if (plain && plain.t >= 0.5) return plain.board;
  const roomy = withRoom(board);
  const more = JSON.stringify(roomy) === JSON.stringify(board) ? undefined : await search(roomy, ranges, fits);
  return more && more.t > (plain?.t ?? 0) ? more.board : plain?.board;
}

/** One sentence for each line that did not get the size asked for, so the reply never claims a size the board does not have. */
export function sizeNotes(board: Board, asked: SizeRange[]): string[] {
  return asked.flatMap((r) => {
    const now = sizeOf(board, r.id);
    if (now === undefined || Math.abs(now - r.to) < 0.5) return [];
    const name = r.words.length > 40 ? `${r.words.slice(0, 38).trimEnd()}…` : r.words;
    return [now > r.from ? `"${name}" is ${Math.round(now)} px (it was ${Math.round(r.from)}): the largest that fits where it is.` : `"${name}" could not be made bigger where it is. Give it more room, or shorten it.`];
  });
}

/** The reply with the size the board really has where the model named the one it asked for ("bigger (96px)"). */
export function withRealSizes(text: string, board: Board, asked: SizeRange[]): string {
  return asked.reduce((out, r) => {
    const now = sizeOf(board, r.id);
    return now === undefined || Math.abs(now - r.to) < 0.5 ? out : out.replace(new RegExp(`(?<![\\d.])${String(r.to).replace('.', '\\.')}(\\s?(?:px|pixels))`, 'g'), `${Math.round(now)}$1`);
  }, text);
}
