/**
 * Making a new element to insert: its tag, its style in the look of the design (tokens, not fixed colours), and where it goes.
 * Pure, so the rules are tested without a browser.
 */
import type { DesignElement } from '@/lib/codesign/types';
import type { InsertKind } from './shortcuts';

export const INSERT_LABEL: Record<InsertKind, string> = { text: 'Text', rectangle: 'Rectangle', circle: 'Circle', line: 'Line', arrow: 'Arrow' };

/** The size a new element starts at, in board pixels. */
export const INSERT_SIZE: Record<InsertKind, { w: number; h: number }> = {
  text: { w: 240, h: 40 },
  rectangle: { w: 160, h: 100 },
  circle: { w: 120, h: 120 },
  line: { w: 160, h: 2 },
  arrow: { w: 200, h: 16 },
};

/**
 * An arrow: a bar and a head. The head is a fixed fourteen-pixel shape at the right end, so stretching the arrow from either end
 * lengthens the bar and never bends the head.
 */
export function arrowElement(id: string, at: { x: number; y: number }, w: number): DesignElement {
  const place = { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` };
  const bar: DesignElement = { id: `${id}-bar`, tag: 'div', style: { position: 'absolute', left: '0', right: '8px', top: '6.5px', height: '3px', 'background-color': 'var(--colour-ink)' }, children: [] };
  const head: DesignElement = {
    id: `${id}-head`, tag: 'svg', style: { position: 'absolute', right: '0px', top: '1px', width: '14px', height: '14px', display: 'block' },
    attrs: { viewBox: '0 0 14 14' }, children: [{ id: `${id}-tip`, tag: 'polygon', style: { fill: 'var(--colour-ink)' }, attrs: { points: '0,0 14,7 0,14' }, children: [] }],
  };
  return { id, tag: 'div', style: { ...place, width: `${w}px`, height: '16px' }, children: [bar, head] };
}

/** A new element, placed absolutely at `at` on its board so it does not push the rest of the layout. */
export function newElement(kind: InsertKind, id: string, at: { x: number; y: number }): DesignElement {
  const place = { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` };
  const { w, h } = INSERT_SIZE[kind];
  if (kind === 'text') {
    return { id, tag: 'p', style: { ...place, margin: '0', width: `${w}px`, color: 'var(--colour-ink)', 'font-size': '24px', 'line-height': '1.3' }, children: [{ text: 'Text' }] };
  }
  if (kind === 'arrow') return arrowElement(id, at, w);
  if (kind === 'line') {
    return { id, tag: 'div', style: { ...place, width: `${w}px`, height: `${h}px`, 'background-color': 'var(--colour-ink)' }, children: [] };
  }
  const round: Record<string, string> = kind === 'circle' ? { 'border-radius': '50%' } : {};
  return { id, tag: 'div', style: { ...place, width: `${w}px`, height: `${h}px`, 'background-color': 'var(--colour-accent)', ...round }, children: [] };
}

/** The top left corner that centres an element of `size` on `centre`, kept inside the board. */
export function insertPoint(board: { w: number; h: number }, centre: { x: number; y: number }, size: { w: number; h: number }): { x: number; y: number } {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(Math.round(v), max));
  return {
    x: clamp(centre.x - size.w / 2, board.w - size.w),
    y: clamp(centre.y - size.h / 2, board.h - size.h),
  };
}

/**
 * A spot for a new element of `size`: `at`, or the next spot down and to the right while it would cover an element already on
 * the board, so a new element never lands on the last one. If no clear spot is found, the spot it was given is kept.
 */
export function freeSpot(at: { x: number; y: number }, taken: Array<{ x: number; y: number; w: number; h: number }>, size: { w: number; h: number }, step = 24): { x: number; y: number } {
  const covers = (p: { x: number; y: number }) => taken.some((t) => p.x < t.x + t.w && t.x < p.x + size.w && p.y < t.y + t.h && t.y < p.y + size.h);
  let p = at;
  for (let i = 0; i < 40 && covers(p); i += 1) {
    p = { x: p.x + step, y: p.y + step };
  }
  return covers(p) ? at : p;
}
