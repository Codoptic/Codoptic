/**
 * Layout rules over the real boxes: the empty band across a slide, a label pressed against the heading under it, a footer
 * that names a different studio from the rest of the design, and words the browser drew something on top of.
 */
import type { Board, Finding } from '../types';
import { MEDIA_TAGS, advice, directTextOf, fault, label, measuredVisits, round, type Ctx, type Visit, type Box } from './context';

/** Slides only: a gap inside the content this tall (as a share of the slide height) with no words or pictures across it. */
export const EMPTY_BAND_SHARE = 0.15;
/** Content that stops above this share of the slide height leaves its lower part empty. */
export const CONTENT_FLOOR_SHARE = 0.7;
/** Posters and social pictures: content should reach this far down the board unless it is composed to sit high. */
export const FILL_FLOOR_SHARE = 0.55;
/** A label and the heading under it: the gap should be at least this share of the label's own size. Scaled to the label, so a big number with a small label above it is not a false alarm. */
export const LABEL_GAP_SHARE = 0.5;
/** Never less than this many px, whatever the label size. */
export const LABEL_GAP_MIN_PX = 4;

function isContent(visit: Visit): boolean {
  return MEDIA_TAGS.has(visit.el.tag) || directTextOf(visit.el).length > 0;
}

/** The vertical empty bands between content boxes, largest first. Boxes are merged so overlaps do not hide a gap. */
export function emptyBands(board: Board, items: Array<{ top: number; bottom: number }>): Array<{ from: number; to: number }> {
  const sorted = [...items].sort((a, b) => a.top - b.top);
  const merged: Array<{ top: number; bottom: number }> = [];
  for (const it of sorted) {
    const last = merged[merged.length - 1];
    if (last && it.top <= last.bottom) last.bottom = Math.max(last.bottom, it.bottom);
    else merged.push({ ...it });
  }
  const bands: Array<{ from: number; to: number }> = [];
  let cursor = 0;
  for (const m of merged) {
    if (m.top > cursor) bands.push({ from: cursor, to: m.top });
    cursor = Math.max(cursor, m.bottom);
  }
  if (cursor < board.h) bands.push({ from: cursor, to: board.h });
  return bands.sort((a, b) => b.to - b.from - (a.to - a.from));
}

/**
 * A slide whose content is spread badly: a gap inside the content, or content that stops above the lower part of the slide.
 * The footer is left out, and so are the top and bottom margins, since a title may start low. The fix is scale, position or a
 * chart, never filler words.
 */
export function composition(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    if (board.fluid) continue;
    // Posters and social pictures are checked for how far down they are used, below; slides keep the stricter floor here.
    if (board.kind === 'poster' || board.kind === 'social') {
      const used = measuredVisits(ctx, board).filter(({ visit, box }) => visit.el !== board.root && isContent(visit) && !isWholeBoard(box, board));
      const low = used.length ? Math.max(...used.map(({ box }) => box.y + box.h)) : 0;
      if (used.length && low < FILL_FLOOR_SHARE * board.h) {
        out.push(advice(board, 'composition', `${board.name}'s content stops at ${round(low)} px, ${Math.round((100 * low) / board.h)}% of the way down. Less than ${Math.round(FILL_FLOOR_SHARE * 100)}% of a ${board.kind} is used: scale it up, or compose it to sit high on purpose.`));
      }
      continue;
    }
    if (board.kind !== 'slide') continue;
    const visits = measuredVisits(ctx, board).filter(({ visit, box }) => visit.el !== board.root && isContent(visit) && !isWholeBoard(box, board) && !isFooter(visit, box, board));
    if (visits.length === 0) continue;
    const items = visits.map(({ box }) => ({ top: box.y, bottom: box.y + box.h }));
    const top = Math.min(...items.map((i) => i.top));
    const bottom = Math.max(...items.map((i) => i.bottom));
    // Gaps between the first and last content only: a margin above or below is not an empty band.
    const [band] = emptyBands(board, items).filter((b) => b.from >= top && b.to <= bottom);
    if (band && band.to - band.from >= EMPTY_BAND_SHARE * board.h) {
      const gap = band.to - band.from;
      out.push(advice(board, 'composition', `${board.name} has an empty band of ${round(gap)} px (${Math.round((100 * gap) / board.h)}% of the slide) between ${round(band.from)} and ${round(band.to)} px, with no words or pictures in it. Scale the content up, move it, or add a chart.`));
    }
    if (bottom < CONTENT_FLOOR_SHARE * board.h) {
      out.push(advice(board, 'composition', `${board.name}'s content stops at ${round(bottom)} px, ${Math.round((100 * bottom) / board.h)}% of the way down, and the rest of the slide is empty. Scale the content up or move it lower.`));
    }
  }
  return out;
}

/**
 * The largest empty band of a board, as a share of its height, that each kind may have on purpose. Set by looking at every
 * layout with its least content: a centred cover, a quote or a phone's "Order placed" may breathe, and a short phone list ends
 * where its rows end. A report, a price list or a dashboard with a third of its height blank looks unfinished.
 */
export const EMPTY_PAGE_SHARE: Record<Board['kind'], number> = { poster: 0.5, social: 0.42, free: 0.4, slide: 0.45, screen: 0.5, document: 0.28 };
/** A wide screen is a dashboard or a web page: it has no thumb zone to leave free. */
const WIDE_SCREEN_SHARE = 0.25;

/**
 * A board whose words and pictures leave one band of empty height larger than its kind allows: a blank lower half, a
 * phone screen with a number and nothing under it, or rows set far apart. The band runs from the top edge, the bottom edge
 * or the footer to the nearest content. Fix it by growing the type, the rows or the picture, or by grouping the content.
 */
export function emptyPage(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    if (board.fluid) continue;
    const used = measuredVisits(ctx, board).filter(({ visit, box }) => visit.el !== board.root && isContent(visit) && !isWholeBoard(box, board));
    const footers = used.filter(({ visit, box }) => isFooter(visit, box, board));
    const body = used.filter((u) => !footers.includes(u));
    if (body.length === 0) continue;
    const stop = footers.length ? Math.min(...footers.map(({ box }) => box.y)) : board.h;
    const items = body.map(({ box }) => ({ top: box.y, bottom: box.y + box.h }));
    const [band] = emptyBands({ ...board, h: stop }, items);
    if (!band) continue;
    const gap = band.to - band.from;
    const limit = board.kind === 'screen' && board.w > board.h ? WIDE_SCREEN_SHARE : EMPTY_PAGE_SHARE[board.kind];
    if (gap > limit * board.h) {
      out.push(fault(board, 'empty-page', `${board.name} has ${round(gap)} px of empty space from ${round(band.from)} to ${round(band.to)} px, ${Math.round((100 * gap) / board.h)}% of the ${board.kind}. A ${board.kind} may leave at most ${Math.round(limit * 100)}% empty in one band: grow the type, rows or picture, or group the content.`));
    }
  }
  return out;
}

function isWholeBoard(box: Box, board: Board): boolean {
  return box.w >= board.w * 0.98 && box.h >= board.h * 0.98;
}

/** A small label whose box ends just above a larger heading, closer than a fraction of the heading's size. */
export function spacing(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    const texts = measuredVisits(ctx, board).filter(({ visit }) => visit.el !== board.root && directTextOf(visit.el).length > 0 && typeof boxOf(ctx, board, visit)?.size === 'number');
    for (const a of texts) {
      for (const b of texts) {
        if (a === b || isAncestorOf(a.visit, b.visit) || isAncestorOf(b.visit, a.visit)) continue;
        const ba = a.box;
        const bb = b.box;
        const sizeA = ba.size ?? 0;
        const sizeB = bb.size ?? 0;
        // a is the label, b the heading under it: the label is smaller and sits above, and they share some width.
        if (!(sizeA <= sizeB * 0.7) || ba.y + ba.h > bb.y + 1) continue;
        const shared = Math.min(ba.x + ba.w, bb.x + bb.w) - Math.max(ba.x, bb.x);
        if (shared < 0.5 * Math.min(ba.w, bb.w)) continue;
        const gap = bb.y - (ba.y + ba.h);
        const needed = Math.max(LABEL_GAP_MIN_PX, LABEL_GAP_SHARE * sizeA);
        if (gap >= needed) continue;
        out.push(advice(board, 'spacing', `${label(a.visit.el)} sits ${round(Math.max(0, gap))} px above the heading ${label(b.visit.el)}; leave at least ${round(needed)} px, or the label reads as part of the heading.`, a.visit.el.id));
      }
    }
  }
  return out;
}

function boxOf(ctx: Ctx, board: Board, visit: Visit): Box | undefined {
  return ctx.measured.get(board.id)?.get(visit.el.id);
}

function isAncestorOf(outer: Visit, inner: Visit): boolean {
  return inner.ancestors.some((a) => a.id === outer.el.id);
}

/** The studio or company name in a block of text: a capitalised phrase ending in a business word. */
const NAME_RE = /\b((?:[A-Z][\w'&-]*)(?:\s+[A-Z][\w'&-]*)*)\s+(Studios?|Bakery|Labs?|Solutions|Group|Agency|Works|Co|Ltd|Pty Ltd|Inc|Company|Kitchen)\b/g;

export function namesIn(text: string): string[] {
  return [...text.matchAll(NAME_RE)].map((m) => `${m[1]} ${m[2]}`.replace(/^The /, ''));
}

/** A footer: a box in the lowest tenth of its board, or an element named like one. */
function isFooter(visit: Visit, box: Box | undefined, board: Board): boolean {
  if (/foot/i.test(visit.el.name ?? '')) return true;
  return !!box && box.y >= board.h * 0.9;
}

/** A footer that names a studio the rest of the design does not use. Names are compared as written. */
export function footerName(ctx: Ctx): Finding[] {
  const body = new Set<string>();
  const footers: Array<{ board: Board; visit: Visit; name: string }> = [];
  for (const board of ctx.boards) {
    for (const visit of ctx.visits.get(board.id) ?? []) {
      // Each element's own words only: a container's text includes its children, and a footer's name must not count as body text.
      const text = directTextOf(visit.el);
      if (!text) continue;
      const box = ctx.measured.get(board.id)?.get(visit.el.id);
      const names = namesIn(text);
      if (isFooter(visit, box, board)) {
        for (const name of names) footers.push({ board, visit, name });
      } else {
        for (const name of names) body.add(name);
      }
    }
  }
  if (body.size === 0) return [];
  const out: Finding[] = [];
  for (const f of footers) {
    if (body.has(f.name)) continue;
    out.push(fault(f.board, 'footer-name', `The footer names "${f.name}", but the rest of the design says "${[...body][0]}". Use one name.`, f.visit.el.id));
  }
  return out;
}

/** Text with something drawn on top of it, as the browser's own hit test found it. Only covers the look step measured count. */
export function covered(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    const byElement = ctx.covers.get(board.id);
    if (!byElement) continue;
    for (const visit of ctx.visits.get(board.id) ?? []) {
      const by = byElement.get(visit.el.id);
      if (!by || by.length === 0) continue;
      const names = by.map((id) => findLabel(ctx, board, id)).join(', ');
      out.push(fault(board, 'covered', `${label(visit.el)} is covered by ${names}, which is drawn on top of its words.`, visit.el.id));
    }
  }
  return out;
}

function findLabel(ctx: Ctx, board: Board, id: string): string {
  for (const v of ctx.visits.get(board.id) ?? []) if (v.el.id === id) return label(v.el);
  return `"${id}"`;
}
