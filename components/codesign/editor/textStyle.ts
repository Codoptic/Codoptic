/**
 * The rules behind the text bar: which elements it serves and the change each control makes. A style change is one operation
 * on the element, so it is one step in History. A list is a real ul or ol with the words in one li, because the style allow-list
 * does not take a display value; the element keeps its id, so references to it still hold.
 */
import type { DesignElement, Token } from '@/lib/codesign/types';

export type Align = 'left' | 'center' | 'right';
export type ListKind = 'bullet' | 'numbered';

const TEXT_TAGS = new Set(['p', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'label', 'li', 'ul', 'ol']);
const LIST_TAG: Record<ListKind, 'ul' | 'ol'> = { bullet: 'ul', numbered: 'ol' };
const MARKER: Record<ListKind, string> = { bullet: 'disc', numbered: 'decimal' };

export function isTextElement(el: { tag: string }): boolean {
  return TEXT_TAGS.has(el.tag);
}

/** Bold is any weight of 600 or more, or the word bold. */
export function isBold(style: Record<string, string>): boolean {
  const w = style['font-weight'];
  return w === 'bold' || Number(w) >= 600;
}

export function boldSet(style: Record<string, string>): Record<string, string> {
  return { 'font-weight': isBold(style) ? '400' : '700' };
}

export function alignSet(align: Align): Record<string, string> {
  return { 'text-align': align };
}

export function alignOf(style: Record<string, string>): Align | null {
  const a = style['text-align'];
  return a === 'left' || a === 'center' || a === 'right' ? a : null;
}

export function listOn(el: { tag: string }, kind: ListKind): boolean {
  return el.tag === LIST_TAG[kind];
}

/**
 * The element with a list turned on, or off when it is already this kind. Turning a list on wraps the words in one item; turning
 * it off puts the item's words back in a paragraph. A list of another kind changes its marker.
 */
export function listElement(el: DesignElement, kind: ListKind): DesignElement {
  if (listOn(el, kind)) {
    const words = el.children.flatMap((c) => ('tag' in c && c.tag === 'li' ? c.children : [c]));
    const style = { ...el.style };
    delete style['list-style-type'];
    delete style['padding-left'];
    return { ...el, tag: 'p', style, children: words };
  }
  const style = { ...el.style, 'list-style-type': MARKER[kind], 'padding-left': '1.25em' };
  if (el.tag === 'ul' || el.tag === 'ol') return { ...el, tag: LIST_TAG[kind], style };
  const item: DesignElement = { id: `${el.id}-item`, tag: 'li', style: {}, children: el.children };
  return { ...el, tag: LIST_TAG[kind], style, children: [item] };
}

export function isItalic(style: Record<string, string>): boolean {
  return style['font-style'] === 'italic';
}

export function italicSet(style: Record<string, string>): Record<string, string> {
  return { 'font-style': isItalic(style) ? 'normal' : 'italic' };
}

/** The text choices made by hand. An empty value removes the property, so the element falls back to what its board draws. */
export function resetTextSet(): Record<string, string> {
  return { 'font-family': '', 'font-size': '', 'font-weight': '', 'font-style': '', color: '', 'text-align': '', 'line-height': '' };
}

/**
 * The font a box shows, in words: a token's label (or "Display font" for font-display), or the first family of the stack
 * without its quotes. Never the token's internal name.
 */
export function fontLabel(value: string, tokens: Token[]): string {
  const v = value.trim();
  if (!v) return '';
  const token = /^var\(--([\w-]+)\)$/.exec(v);
  if (token) {
    const found = tokens.find((t) => t.name === token[1]);
    if (!found) return token[1]!;
    return found.label ?? `${found.name.replace(/^font-/, '').replace(/^./, (c) => c.toUpperCase())} font`;
  }
  return v.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
}
