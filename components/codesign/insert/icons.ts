/**
 * The icon set the layouts already draw, searchable, and as an element of a board in the design's accent colour. Pure.
 */
import { ICON_NAMES, ICONS, icon } from '@/lib/codesign/layouts/parts';
import { WEB_ICON_NAMES, WEB_ICONS } from '@/lib/codesign/layouts/parts-web';
import type { DesignElement } from '@/lib/codesign/types';

/** Every icon name, once each, in alphabetical order. */
export function iconNames(): string[] {
  return [...new Set([...ICON_NAMES, ...WEB_ICON_NAMES])].sort();
}

/** The icons whose name contains the words typed. Blank words keep them all. */
export function filterIcons(words: string): string[] {
  const q = words.trim().toLowerCase();
  return q ? iconNames().filter((name) => name.includes(q)) : iconNames();
}

/** An icon of 64 by 64 in the accent colour, placed absolutely at `at`. */
export function iconElement(id: string, name: string, at: { x: number; y: number }, size = 64): DesignElement {
  const el = icon(id, name, { size, colourName: 'accent' });
  return {
    ...el,
    style: { ...el.style, position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` },
  };
}

/** The drawn shapes of one icon, for showing it in the picker. Unknown names have none. */
export function iconShapes(name: string): Array<{ t: 'path'; d: string } | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number } | { t: 'circle'; cx: number; cy: number; r: number }> {
  return ICONS[name] ?? WEB_ICONS[name] ?? [];
}
