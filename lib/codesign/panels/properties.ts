/**
 * Pure rules behind the Properties panel: reading a value for one or several selected elements, changing a number with
 * the keyboard, naming a design token, and turning a picked value into the style change to send. No React here.
 */
import { parseColour, toHex } from '@/lib/codesign/checks/colour';
import { moveStyle } from '@/components/codesign/editor/elements';
import type { DesignElement, DesignOp, Token } from '@/lib/codesign/types';

export type FieldValue =
  | { state: 'unset' }
  | { state: 'same'; value: string }
  | { state: 'mixed' };

/** One value for every selected element: the shared value, Mixed when they differ, unset when none has it. */
export function fieldValue(elements: DesignElement[], prop: string): FieldValue {
  if (!elements.length) return { state: 'unset' };
  const values = elements.map((e) => e.style[prop] ?? '');
  if (values.every((v) => v === '')) return { state: 'unset' };
  if (values.every((v) => v === values[0])) return { state: 'same', value: values[0]! };
  return { state: 'mixed' };
}

const NUMBER = /^(-?\d*\.?\d+)\s*(px|%|em|rem|vw|vh|deg)?$/i;

/** A plain length or number, such as 12px, 1.5 or 50%. Words and token references give nothing. */
export function parseNumber(value: string): { n: number; unit: string } | null {
  const m = NUMBER.exec(value.trim());
  if (!m) return null;
  return { n: Number(m[1]), unit: (m[2] ?? '').toLowerCase() };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Moves a number by `delta` and keeps its unit. Lengths never go below zero; an empty or word value starts from zero. */
export function adjustNumber(value: string, delta: number, opts: { min?: number } = {}): string {
  const parsed = parseNumber(value) ?? { n: 0, unit: 'px' };
  const min = opts.min ?? (parsed.unit === '' && parsed.n < 0 ? -Infinity : 0);
  return `${round2(Math.max(min, parsed.n + delta))}${parsed.unit}`;
}

const TOKEN = /^var\(--([a-zA-Z0-9_-]+)\)$/;

/** The token name a value refers to, or null when the value is not a token. */
export function tokenNameOf(value: string): string | null {
  return TOKEN.exec(value.trim())?.[1] ?? null;
}

export function tokenRef(name: string): string {
  return `var(--${name})`;
}

export type TokenFieldKind = Token['kind'];

/** Tokens a field can use, by the kind of value it takes. */
export function tokensFor(tokens: Token[], kind: TokenFieldKind): Token[] {
  return tokens.filter((t) => t.kind === kind);
}

/** The colour as a six-digit hex value for the picker, or null when it is a token or a word the picker cannot show. */
export function colourHex(value: string): string | null {
  const rgb = parseColour(value);
  return rgb ? toHex(rgb) : null;
}

/** Where an element is moved to, from its translate transform. Positions are offsets, so they are what the canvas moves. */
export function positionOf(el: DesignElement): { x: number; y: number } {
  const m = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(el.style.transform ?? '');
  return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
}

/**
 * The style change for one property. `x` and `y` move the element and keep the other axis and any other transform.
 * An empty value removes an ordinary property (the operation's own rule) and resets a moved axis to zero.
 */
export function propertySet(style: Record<string, string>, prop: string, value: string): Record<string, string> {
  if (prop === 'x' || prop === 'y') {
    const cur = positionOf({ id: '', tag: 'div', style, children: [] });
    const x = prop === 'x' ? parseNumber(value)?.n ?? 0 : cur.x;
    const y = prop === 'y' ? parseNumber(value)?.n ?? 0 : cur.y;
    return moveStyle({ ...style, transform: style.transform ?? '' }, x - cur.x, y - cur.y);
  }
  return { [prop]: value };
}

/** One style change per selected element. Locked elements are left to the operation's own lock check. */
export function styleOps(board: string, elements: DesignElement[], set: Record<string, string>): DesignOp[] {
  return elements.map((el) => ({ op: 'style', board, id: el.id, set }));
}

/** A position change for each element: each one keeps its own other axis. */
export function positionOps(board: string, elements: DesignElement[], prop: 'x' | 'y', value: string): DesignOp[] {
  return elements.map((el) => ({ op: 'style', board, id: el.id, set: propertySet(el.style, prop, value) }));
}

/**
 * The offset to write so an element is drawn at `target`. Its drawn position already includes its offset, so the new offset
 * is the old one moved by the difference. Used for X and Y, which show where the element is drawn.
 */
export function offsetForDrawn(offset: number, drawn: number, target: number): number {
  return Math.round((offset + (target - drawn)) * 100) / 100;
}

/** The value the canvas draws for a property of one element, when the canvas reports it. Quiet text for a placeholder. */
export function drawnValue(box: { x?: number; y?: number; w: number; h: number; size?: number; colour?: string; font?: string; behind?: string } | undefined, prop: string): string | undefined {
  if (!box) return undefined;
  if (prop === 'x' && box.x !== undefined) return `${Math.round(box.x)}px`;
  if (prop === 'y' && box.y !== undefined) return `${Math.round(box.y)}px`;
  if (prop === 'width') return `${Math.round(box.w)}px`;
  if (prop === 'height') return `${Math.round(box.h)}px`;
  if (prop === 'font-size' && box.size !== undefined) return `${Math.round(box.size * 100) / 100}px`;
  if (prop === 'color' && box.colour) return box.colour;
  if (prop === 'background-color' && box.behind) return box.behind;
  if (prop === 'font-family' && box.font) return box.font;
  return undefined;
}

const WORD_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'button', 'label', 'li', 'strong', 'em', 'small', 'blockquote', 'figcaption', 'td', 'th']);

/** What an element is, for the Properties panel: whether it holds words, is a box that holds children, a flex or grid container, a picture or a link. */
export function kindOf(elements: DesignElement[]): { words: boolean; container: boolean; flex: boolean; grid: boolean; picture: boolean; link: boolean } {
  const any = (f: (e: DesignElement) => boolean) => elements.some(f);
  return {
    words: any((e) => WORD_TAGS.has(e.tag) || e.children.some((c) => 'text' in c)),
    container: any((e) => /flex|grid/.test(e.style.display ?? '')),
    flex: any((e) => /flex/.test(e.style.display ?? '') && !/grid/.test(e.style.display ?? '')),
    grid: any((e) => /grid/.test(e.style.display ?? '')),
    picture: any((e) => e.tag === 'img' || e.tag === 'video'),
    link: any((e) => e.tag === 'a'),
  };
}
