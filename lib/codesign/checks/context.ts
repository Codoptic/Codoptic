/**
 * What every check reads: the design, and where each element was drawn in the preview. Boxes are in CSS pixels from the
 * top-left of their board. A check never draws anything and never changes the design.
 */
import type { Board, BoardBoxes, Design, DesignElement, DesignNode, Finding } from '../types';

export type Box = BoardBoxes['boxes'][string];

export interface Visit {
  el: DesignElement;
  /** Every element above this one, from the board's root down. */
  ancestors: DesignElement[];
}

export interface Ctx {
  design: Design;
  boards: Board[];
  /** board id -> element id -> measured box. Boards with no measurement are skipped by the box checks. */
  measured: Map<string, Map<string, Box>>;
  /** board id -> visible elements in document order (hidden subtrees left out). */
  visits: Map<string, Visit[]>;
  /** Every element id in the design, hidden or not. */
  allIds: Set<string>;
  /** board id -> text element id -> ids of elements the browser drew on top of its words. Absent when not measured. */
  covers: Map<string, Map<string, string[]>>;
}

export type Rule = (ctx: Ctx) => Finding[];

export const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'strong', 'em', 'u', 's', 'small', 'sup', 'sub', 'a', 'button', 'label', 'li', 'td', 'th', 'figcaption', 'blockquote', 'pre', 'code', 'text', 'tspan']);
export const MEDIA_TAGS = new Set(['img', 'video', 'svg']);
export const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea']);

export function isElement(node: DesignNode): node is DesignElement {
  return 'tag' in node;
}

/** Text the element shows itself and inside its children, joined with single spaces. */
export function textOf(el: DesignElement): string {
  const parts: string[] = [];
  for (const child of el.children) {
    if (isElement(child)) {
      if (!child.hidden) parts.push(textOf(child));
    } else parts.push(child.text);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Text written directly in the element, not in its children. Used where a nested element would be counted twice. */
export function directTextOf(el: DesignElement): string {
  return el.children
    .filter((c): c is { text: string } => !isElement(c))
    .map((c) => c.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A short name for a message: the element's own name, else its words, else its tag. */
export function label(el: DesignElement): string {
  if (el.name) return `"${el.name}"`;
  const words = textOf(el);
  if (words) return `"${words.length > 32 ? `${words.slice(0, 31)}…` : words}"`;
  return `<${el.tag}>`;
}

export function walkVisible(root: DesignElement): Visit[] {
  const out: Visit[] = [];
  const visit = (el: DesignElement, ancestors: DesignElement[]) => {
    if (el.hidden) return;
    out.push({ el, ancestors });
    for (const child of el.children) if (isElement(child)) visit(child, [...ancestors, el]);
  };
  visit(root, []);
  return out;
}

export function collectIds(root: DesignElement, into: Set<string>): void {
  into.add(root.id);
  for (const child of root.children) if (isElement(child)) collectIds(child, into);
}

export function buildCtx(design: Design, measured: BoardBoxes[], covers: Record<string, Record<string, string[]>> = {}): Ctx {
  const measuredMap = new Map<string, Map<string, Box>>();
  for (const m of measured) measuredMap.set(m.board, new Map(Object.entries(m.boxes)));
  const visits = new Map<string, Visit[]>();
  const allIds = new Set<string>();
  for (const b of design.boards) {
    visits.set(b.id, walkVisible(b.root));
    collectIds(b.root, allIds);
  }
  const coverMap = new Map<string, Map<string, string[]>>();
  for (const [board, byElement] of Object.entries(covers)) coverMap.set(board, new Map(Object.entries(byElement)));
  return { design, boards: design.boards, measured: measuredMap, visits, allIds, covers: coverMap };
}

/** Each measured, visible element of a board with its box, in document order. */
export function measuredVisits(ctx: Ctx, board: Board): Array<{ visit: Visit; box: Box }> {
  const boxes = ctx.measured.get(board.id);
  if (!boxes) return [];
  const out: Array<{ visit: Visit; box: Box }> = [];
  for (const visit of ctx.visits.get(board.id) ?? []) {
    const box = boxes.get(visit.el.id);
    if (box) out.push({ visit, box });
  }
  return out;
}

export function fault(board: Board, rule: Finding['rule'], text: string, element?: string): Finding {
  return { rule, level: 'fault', board: board.id, element, text };
}

export function advice(board: Board, rule: Finding['rule'], text: string, element?: string): Finding {
  return { rule, level: 'advice', board: board.id, element, text };
}

export const round = (n: number) => Math.round(n * 10) / 10;
