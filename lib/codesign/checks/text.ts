/** Rules about words: contrast, size for the kind of board, and whether the asked-for font was drawn. */
import type { Board, Finding } from '../types';
import { TEXT_TAGS, fault, advice, label, measuredVisits, round, textOf, type Ctx, type Visit, type Box } from './context';
import { contrastRatio, parseColour, resolveColour, type Rgb } from './colour';

/** The smallest type that is fair for a kind of board, in CSS px. Scales with width where the board is a fixed stage. */
export function minTextPx(board: Pick<Board, 'kind' | 'w'>): number {
  switch (board.kind) {
    case 'screen': return 12;
    case 'document': return 10;
    case 'slide': return round(board.w * 0.013);
    case 'poster': return round(board.w * 0.012);
    case 'social': return round(board.w * 0.014);
    default: return 10;
  }
}

/** Text against the colour behind it. The background is read from the design; anything it cannot read, it skips. */
export function contrast(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!TEXT_TAGS.has(visit.el.tag) || !textOf(visit.el)) continue;
      const fg = textColour(visit, box, ctx);
      const bg = backgroundOf(visit, board, ctx, box);
      if (!fg || !bg) continue;
      const ratio = contrastRatio(fg, bg);
      const large = isLarge(visit, box);
      const need = large ? 3 : 4.5;
      if (ratio < need) {
        out.push(fault(board, 'contrast', `${label(visit.el)} has contrast ${ratio.toFixed(2)}:1 against its background; ${need}:1 is needed${large ? ' for large text' : ''}.`, visit.el.id));
      }
    }
  }
  return out;
}

function textColour(visit: Visit, box: Box, ctx: Ctx): Rgb | undefined {
  return (box.colour ? parseColour(box.colour) : undefined) ?? resolveColour(visit.el.style.color, ctx.design.tokens);
}

/**
 * The colour painted under the text: the nearest element, going back in paint order, that has a background and covers the
 * middle of the text. That is its own background, then earlier siblings (a band drawn over the page), then its ancestors.
 * A gradient, picture or unreadable value stops the search and the text is skipped.
 */
function backgroundOf(visit: Visit, board: Board, ctx: Ctx, box: Box): Rgb | undefined {
  const order = ctx.visits.get(board.id) ?? [];
  const boxes = ctx.measured.get(board.id);
  const at = order.findIndex((v) => v.el === visit.el);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  for (let i = at; i >= 0; i--) {
    const candidate = order[i];
    if (!candidate) continue;
    const value = candidate.el.style['background-color'] ?? candidate.el.style.background;
    if (value === undefined || /^(transparent|none|inherit)$/i.test(value.trim())) continue;
    const b = boxes?.get(candidate.el.id);
    const covers = b ? cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h : candidate.el === visit.el || visit.ancestors.includes(candidate.el);
    if (!covers) continue;
    return resolveColour(value, ctx.design.tokens);
  }
  return undefined;
}

/** WCAG large text: 24 px and up, or 18.66 px bold. */
function isLarge(visit: Visit, box: Box): boolean {
  const size = box.size ?? pxOf(visit.el.style['font-size']) ?? 0;
  const weight = visit.el.style['font-weight'];
  const bold = weight === 'bold' || Number(weight) >= 700;
  return size >= 24 || (bold && size >= 18.66);
}

function pxOf(value: string | undefined): number | undefined {
  const m = value ? /^([\d.]+)px$/.exec(value.trim()) : null;
  return m ? Number(m[1]) : undefined;
}

export function smallText(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const board of ctx.boards) {
    const min = minTextPx(board);
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!TEXT_TAGS.has(visit.el.tag) || !textOf(visit.el) || box.size === undefined) continue;
      if (box.size < min - 0.01) {
        out.push(fault(board, 'small-text', `${label(visit.el)} is set at ${round(box.size)} px; the smallest fair type on a ${board.kind} is ${min} px.`, visit.el.id));
      }
    }
  }
  return out;
}

/** The family asked for must be the one drawn; a design that uses more than two families is advised to use fewer. */
export function font(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const families = new Set<string>();
  for (const board of ctx.boards) {
    for (const visit of ctx.visits.get(board.id) ?? []) {
      const family = firstFamily(resolveFont(visit.el.style['font-family'], ctx));
      if (family) families.add(family.toLowerCase());
    }
  }
  const firstBoard = ctx.boards[0];
  if (families.size > 2 && firstBoard) {
    out.push(advice(firstBoard, 'font', `The design uses ${families.size} font families; two is the most a calm design needs.`));
  }
  for (const board of ctx.boards) {
    for (const { visit, box } of measuredVisits(ctx, board)) {
      if (!textOf(visit.el) || !box.font) continue;
      const asked = firstFamily(resolveFont(visit.el.style['font-family'], ctx));
      if (!asked) continue;
      if (!box.font.toLowerCase().includes(asked.toLowerCase())) {
        out.push(fault(board, 'font', `${label(visit.el)} asks for ${asked} but ${box.font} was drawn; the font did not load.`, visit.el.id));
      }
    }
  }
  return out;
}

/** A font-family that names a token, such as var(--font-body), becomes the token's value. */
function resolveFont(value: string | undefined, ctx: Ctx): string | undefined {
  const ref = value ? /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(value.trim()) : null;
  if (!ref) return value;
  return ctx.design.tokens.find((t) => t.name === ref[1])?.value ?? value;
}

function firstFamily(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const first = (value.split(',')[0] ?? '').trim().replace(/^['"]|['"]$/g, '');
  return first || undefined;
}
