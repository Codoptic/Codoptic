/**
 * Links on a text element. The words of the element are wrapped in one link, so the element keeps its tag and style, and
 * taking the link off puts the words back as they were. A link may point only inside the design (#name), because the
 * preview and the attribute rules allow nothing else; code and data addresses are refused here before anything is sent.
 */
import type { DesignElement } from '@/lib/codesign/types';

export type LinkCheck = { ok: true; href: string } | { ok: false; reason: string };

const INSIDE = /^#[A-Za-z0-9_-]{1,64}$/;
const CODE_OR_DATA = /^(javascript|data|vbscript|file):/i;
const OUTSIDE = /^(https?|mailto):/i;

/** Whether a typed address can be used as a link. Pure, so the box and the tests agree. */
export function checkLink(input: string): LinkCheck {
  const href = input.trim();
  if (!href) return { ok: false, reason: 'Type an address, or pick a board below.' };
  if (CODE_OR_DATA.test(href)) return { ok: false, reason: 'That kind of address is not allowed, because it runs code or embeds data.' };
  if (INSIDE.test(href)) return { ok: true, href };
  if (OUTSIDE.test(href)) return { ok: false, reason: 'Links to outside addresses are not allowed in a design yet. Pick a board instead.' };
  return { ok: false, reason: 'Pick a board below, or type a link to a board as #name.' };
}

/** The address the element links to, or null when it has no link. */
export function linkOf(el: DesignElement): string | null {
  if (el.tag === 'a') return el.attrs?.href ?? null;
  const only = el.children.length === 1 ? el.children[0] : undefined;
  if (only && 'tag' in only && only.tag === 'a') return only.attrs?.href ?? null;
  return null;
}

/** The element with its words linked to `href`, or with the link taken off when `href` is null. One replacement of the element. */
export function withLink(el: DesignElement, href: string | null): DesignElement {
  const wrapped = el.children.length === 1 && 'tag' in el.children[0]! && el.children[0]!.tag === 'a' ? (el.children[0] as DesignElement) : null;
  if (href === null) {
    if (el.tag === 'a') return { ...el, tag: 'p', attrs: undefined, children: el.children };
    return wrapped ? { ...el, children: wrapped.children } : el;
  }
  if (wrapped) return { ...el, children: [{ ...wrapped, attrs: { ...wrapped.attrs, href } }] };
  const link: DesignElement = { id: `${el.id}-link`, tag: 'a', style: {}, attrs: { href }, children: el.children };
  return { ...el, children: [link] };
}
