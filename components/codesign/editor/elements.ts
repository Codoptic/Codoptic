/** Element geometry and reading, as pure functions. Positions come from the frame's boxes, in board pixels. */
import type { DesignElement, DesignNode } from '@/lib/codesign/types';

export function findElement(root: DesignElement, id: string): DesignElement | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    const found = findElement(child, id);
    if (found) return found;
  }
  return null;
}

export function parentOf(root: DesignElement, id: string): DesignElement | null {
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    if (child.id === id) return root;
    const found = parentOf(child, id);
    if (found) return found;
  }
  return null;
}

const TRANSLATE = /translate\(\s*-?[\d.]+px\s*,\s*-?[\d.]+px\s*\)/g;

/** The transform that moves an element by dx, dy more. Other transforms it has are kept after the translate. */
export function moveStyle(style: Record<string, string>, dx: number, dy: number): { transform: string } {
  const current = style.transform ?? '';
  const before = current.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/);
  const x = Math.round((before ? Number(before[1]) : 0) + dx);
  const y = Math.round((before ? Number(before[2]) : 0) + dy);
  const rest = current.replace(TRANSLATE, '').trim();
  return { transform: [`translate(${x}px, ${y}px)`, rest].filter(Boolean).join(' ') };
}

/** Whole-pixel width and height, never below one pixel. */
export function resizeStyle(w: number, h: number): { width: string; height: string } {
  return { width: `${Math.max(1, Math.round(w))}px`, height: `${Math.max(1, Math.round(h))}px` };
}

/** The words directly inside an element, joined. */
export function textOf(el: DesignElement): string {
  return el.children.map((c: DesignNode) => ('text' in c ? c.text : '')).join('');
}

/** An element can be edited in place when it holds words and no other elements. */
export function isTextual(el: DesignElement): boolean {
  return el.children.length > 0 && el.children.every((c) => !('tag' in c));
}

/**
 * Where a dragged item lands among its siblings in a row or column: before every sibling whose centre is further along.
 * `siblingCentres` leaves out the dragged item.
 */
export function reorderIndex(siblingCentres: number[], dragCentre: number): number {
  return siblingCentres.filter((c) => c < dragCentre).length;
}

/** A copy of an element with new ids for it and every element under it, so a duplicate never shares an id. */
export function cloneElement(el: DesignElement, newId: () => string): DesignElement {
  return {
    ...el,
    id: newId(),
    style: { ...el.style },
    attrs: el.attrs ? { ...el.attrs } : undefined,
    children: el.children.map((c: DesignNode) => ('tag' in c ? cloneElement(c, newId) : { ...c })),
  };
}
