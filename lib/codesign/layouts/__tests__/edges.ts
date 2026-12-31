/**
 * Measured checks for poster and social boards. They read the drawn page (the boxes Chromium measured), not the style
 * the layout asked for, so a box pushed past an edge or stacked on another is seen. Limits, and why:
 * - Margin: a word closer to the board's edge than the layout's margin, unless the layout bleeds it. The margin is what
 *   the designer chose for that size, so a word inside it is not "near" the edge by accident.
 * - Cut: a word box that leaves the board, or that overflows its own box vertically (clipped by its box).
 * - Minimum size, from the drawn font size: a poster is read from two metres, so body text is at least height / 45 (34 px on
 *   a 1528 px poster, 24 px on a 1080 px wide poster). A social post is seen on a phone, so body text is at least 28 px
 *   (the same figure the rules test uses). Capitals (labels) are exempt, as they are in the rules test.
 * - Overlap: two words' own boxes that share more than 4 px in both directions.
 * - Unused area: a band across the whole board, with no word or picture in it, that is over 30% of the board's height or
 *   width. Under 30% a band reads as breathing space; over it, the board looks unfinished.
 */
import type { BoardBoxes, DesignElement, DesignNode } from '../../types';

export interface EdgeOptions {
  /** The layout's margin for this size, in px. */
  margin: number;
  /** Minimum drawn size of body (non-capitals) text, in px. */
  minBody: number;
  /** Ids of words the layout lets bleed to the edge. Empty for every shipped layout. */
  bleed?: string[];
}

export interface EdgeFinding {
  kind: 'cut' | 'margin' | 'small' | 'overlap' | 'unused';
  ids: string[];
  text: string;
}

type Box = BoardBoxes['boxes'][string];

const isElement = (n: DesignNode): n is DesignElement => 'tag' in n;

/** Elements that carry words of their own (not only through a child element). */
function wordElements(root: DesignElement): Array<{ e: DesignElement; caps: boolean }> {
  const out: Array<{ e: DesignElement; caps: boolean }> = [];
  const walk = (e: DesignElement) => {
    if (e.children.some((c) => !isElement(c) && c.text.trim())) out.push({ e, caps: e.style['text-transform'] === 'uppercase' });
    for (const c of e.children) if (isElement(c)) walk(c);
  };
  walk(root);
  return out;
}

/** Elements that draw a picture, a shape or a background: they count as content for the unused-area check. */
function pictureElements(root: DesignElement): DesignElement[] {
  const out: DesignElement[] = [];
  const walk = (e: DesignElement) => {
    if (e.tag === 'img' || e.tag === 'svg' || e.style.background) out.push(e);
    for (const c of e.children) if (isElement(c)) walk(c);
  };
  walk(root);
  return out;
}

function overlapping(a: Box, b: Box): boolean {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 4 && dy > 4;
}

/** The largest band across the board that no box covers, along one axis. Returns its size in px. */
function largestGap(spans: Array<[number, number]>, length: number): number {
  const sorted = spans.map(([a, b]) => [Math.max(0, a), Math.min(length, b)] as [number, number]).sort((p, q) => p[0] - q[0]);
  let reach = 0;
  let best = 0;
  for (const [a, b] of sorted) {
    if (a > reach) best = Math.max(best, a - reach);
    reach = Math.max(reach, b);
  }
  return Math.max(best, length - reach);
}

export function edgeFindings(root: DesignElement, measured: BoardBoxes['boxes'], board: { w: number; h: number }, opts: EdgeOptions): EdgeFinding[] {
  const found: EdgeFinding[] = [];
  const bleed = new Set(opts.bleed ?? []);
  const words = wordElements(root).filter(({ e }) => measured[e.id]);
  const label = (id: string) => `"${id}"`;

  for (const { e, caps } of words) {
    const b = measured[e.id]!;
    const right = board.w - (b.x + b.w);
    const bottom = board.h - (b.y + b.h);
    if (bleed.has(e.id)) continue;
    if (b.x < -0.5 || b.y < -0.5 || right < -0.5 || bottom < -0.5) {
      found.push({ kind: 'cut', ids: [e.id], text: `${label(e.id)} runs ${Math.max(0, -b.y, -b.x, -right, -bottom).toFixed(0)} px past the board's edge` });
    } else if (b.scrollH > b.h + 2) {
      found.push({ kind: 'cut', ids: [e.id], text: `${label(e.id)} has ${(b.scrollH - b.h).toFixed(0)} px of words clipped by its own box` });
    }
    const nearest = Math.min(b.x, b.y, right, bottom);
    if (nearest < opts.margin - 1 && nearest >= -0.5) {
      const side = [['left', b.x], ['top', b.y], ['right', right], ['bottom', bottom]].sort((p, q) => (p[1] as number) - (q[1] as number))[0]![0];
      found.push({ kind: 'margin', ids: [e.id], text: `${label(e.id)} is ${nearest.toFixed(0)} px from the ${side} edge; the margin is ${opts.margin} px` });
    }
    if (!caps && typeof b.size === 'number' && b.size < opts.minBody) {
      found.push({ kind: 'small', ids: [e.id], text: `${label(e.id)} body text is ${b.size.toFixed(0)} px; the minimum for this board is ${opts.minBody.toFixed(0)} px` });
    }
  }

  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      const a = measured[words[i]!.e.id]!;
      const b = measured[words[j]!.e.id]!;
      if (overlapping(a, b)) found.push({ kind: 'overlap', ids: [words[i]!.e.id, words[j]!.e.id], text: `${label(words[i]!.e.id)} and ${label(words[j]!.e.id)} overlap` });
    }
  }

  const solid = [...words.map(({ e }) => measured[e.id]), ...pictureElements(root).map((e) => measured[e.id])].filter((b): b is Box => Boolean(b));
  if (solid.length > 0) {
    const rowGap = largestGap(solid.map((b) => [b.y, b.y + b.h] as [number, number]), board.h);
    const colGap = largestGap(solid.map((b) => [b.x, b.x + b.w] as [number, number]), board.w);
    if (rowGap > board.h * 0.3) found.push({ kind: 'unused', ids: [], text: `an empty band ${rowGap.toFixed(0)} px tall (${((rowGap / board.h) * 100).toFixed(0)}% of the board) has no words or pictures` });
    if (colGap > board.w * 0.3) found.push({ kind: 'unused', ids: [], text: `an empty band ${colGap.toFixed(0)} px wide (${((colGap / board.w) * 100).toFixed(0)}% of the board) has no words or pictures` });
  }
  return found;
}
