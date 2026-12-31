/**
 * The way out for a free-HTML board that still has faults after its repair: the same words, in the nearest layout of a family
 * that fits the board's kind. The design's own look is kept: a token already in the design is not changed, and a missing one is
 * added. The board keeps its id, name, place and page; only its drawing changes.
 */
import { choose, layoutsOf, themeById } from '../layouts';
import type { BriefFacts, Family, Layout } from '../layouts';
import { fillBoardContent } from './fill';
import type { Board, BoardKind, Design, DesignElement, DesignOp, Finding } from '../types';

/** The faults that mean a free board did not come out right: words on words, a box hidden under another, nothing drawn, or pushed out. */
const BROKEN = new Set<Finding['rule']>(['overlap', 'covered', 'empty', 'outside', 'composition']);

export function isBrokenBoard(faults: Finding[]): boolean {
  return faults.some((f) => BROKEN.has(f.rule));
}

const FAMILIES_BY_KIND: Record<BoardKind, Family[]> = {
  slide: ['slide'],
  document: ['report', 'price', 'certificate'],
  poster: ['poster'],
  social: ['social'],
  screen: ['phone', 'web', 'dashboard'],
  free: ['web', 'report', 'slide', 'poster'],
};

/** The words an element shows directly, in reading order, with the tag they sit in. */
function wordsOf(root: DesignElement): Array<{ tag: string; text: string }> {
  const out: Array<{ tag: string; text: string }> = [];
  const walk = (el: DesignElement) => {
    const own = el.children.filter((c): c is { text: string } => !('tag' in c)).map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
    if (own) out.push({ tag: el.tag, text: own });
    for (const c of el.children) if ('tag' in c) walk(c);
  };
  walk(root);
  return out;
}

/** The words for a layout's required text slots: the headline first, then the rest in reading order. Undefined when a slot has no words. */
/** Puts the words into the layout's text slots, required ones first, then optional ones. Words left over count against the layout. */
export function contentFromWords(layout: Layout, words: Array<{ tag: string; text: string }>): (Record<string, unknown> & { __left?: number }) | undefined {
  const headline = words.find((w) => /^h[1-3]$/.test(w.tag)) ?? words[0];
  if (!headline) return undefined;
  const pool = [headline.text, ...words.filter((w) => w !== headline).map((w) => w.text).filter((t) => t !== headline.text)];
  const content: Record<string, unknown> = {};
  for (const slot of layout.slots) {
    if (slot.kind !== 'text' || !slot.required) continue;
    const next = pool.shift();
    if (next === undefined) return undefined;
    content[slot.name] = next;
  }
  for (const slot of layout.slots) {
    if (slot.kind !== 'text' || slot.required || pool.length === 0) continue;
    content[slot.name] = pool.shift();
  }
  for (const slot of layout.slots) if (slot.required && slot.kind !== 'text') return undefined;
  if (pool.length) Object.defineProperty(content, '__left', { value: pool.length, enumerable: false });
  return content;
}

export type Replacement = { ok: true; board: Board; ops: DesignOp[]; layout: string } | { ok: false; reason: string };

/** Draws the same words in the nearest layout that fits. Tries the family's layouts in order, the one with most matching slots first. */
export async function replaceFreeBoard(design: Design, boardId: string): Promise<Replacement> {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) return { ok: false, reason: `There is no board ${boardId}.` };
  if (board.fill) return { ok: false, reason: `${boardId} was made from a layout already.` };
  const words = wordsOf(board.root);
  const families = FAMILIES_BY_KIND[board.kind] ?? ['web'];
  const candidates = families
    .flatMap((f) => layoutsOf(f))
    .map((l) => ({ l, fit: contentFromWords(l, words) }))
    .filter((c): c is { l: Layout; fit: Record<string, unknown> & { __left?: number } } => c.fit !== undefined)
    .sort((a, b) => (a.fit.__left ?? 0) - (b.fit.__left ?? 0) || Object.keys(b.fit).length - Object.keys(a.fit).length);
  if (candidates.length === 0) return { ok: false, reason: `The words of ${boardId} do not fit any ${families.join(' or ')} layout.` };

  const existingTheme = design.boards.find((b) => b.fill)?.fill?.theme;
  const family = families[0] ?? 'web';
  const theme = existingTheme && themeById(existingTheme) ? existingTheme : choose({ kind: (family === 'slide' ? 'deck' : family) as BriefFacts['kind'] }).theme;
  for (const { l, fit } of candidates.slice(0, 8)) {
    const filled = await fillBoardContent({ layout: l.id, theme, content: fit });
    if (!filled.ok) continue;
    const missing = filled.tokens.filter((t) => !design.tokens.some((d) => d.name === t.name));
    const next: Board = {
      ...board,
      kind: filled.kind,
      w: filled.w,
      h: filled.h,
      ...(filled.fluid ? { fluid: true } : {}),
      root: filled.root,
      fill: { layout: l.id, theme: filled.theme, size: filled.size, content: fit },
    };
    const index = design.boards.indexOf(board);
    const ops: DesignOp[] = [
      ...missing.map((t): DesignOp => ({ op: 'token.put', token: { name: t.name, value: t.value, kind: t.kind } })),
      { op: 'board.remove', board: board.id },
      { op: 'board.add', board: next, index },
    ];
    return { ok: true, board: next, ops, layout: l.id };
  }
  return { ok: false, reason: `No layout of ${families.join(' or ')} could draw the words of ${boardId} at a readable size.` };
}
