/**
 * Shared frame pieces for the families: the board root with its margins, a flexible body, and the small rows and columns
 * the compositions are made of. Every margin comes from the size's scale (never less than 5% of the short side).
 */
import { el, group, px, row, stack, colour, token } from '../build';
import type { Style } from '../build';
import type { DesignElement } from '../../types';
import type { BuildCtx, Layout } from '../types';

export interface RootOpts {
  /** Padding in px: one value, or [vertical, horizontal]. Defaults to the size's margin. */
  pad?: number | [number, number];
  direction?: 'column' | 'row';
  justify?: 'flex-start' | 'center' | 'flex-end' | 'space-between';
  align?: 'stretch' | 'flex-start' | 'center' | 'flex-end';
  gap?: number;
  paper?: string;
  /** The colour of words on the paper, as a theme colour name. */
  ink?: string;
}

export function root(c: BuildCtx, children: Array<DesignElement | undefined | false | null>, o: RootOpts = {}): DesignElement {
  const s = c.size;
  const pad = o.pad ?? s.margin;
  const style: Style = {
    width: px(s.w),
    'box-sizing': 'border-box',
    background: colour(o.paper ?? 'paper'),
    color: colour(o.ink ?? 'ink'),
    'font-family': token('font-sans'),
    display: 'flex',
    'flex-direction': o.direction ?? 'column',
    'justify-content': o.justify ?? 'space-between',
    'align-items': o.align ?? 'stretch',
    gap: px(o.gap ?? s.gutter),
    padding: Array.isArray(pad) ? `${px(pad[0])} ${px(pad[1])}` : px(pad),
    ...(s.fluid ? { 'min-height': px(s.h) } : { height: px(s.h) }),
  };
  return el('root', 'div', style, children.filter((k): k is DesignElement => Boolean(k)));
}

/** A column of things that closes up when one is missing. */
export function col(id: string, children: Array<DesignElement | undefined | false | null>, gap: number, extra: Style = {}): DesignElement | undefined {
  return group(id, stack(gap, extra), children);
}

/** A row of things that closes up when one is missing. */
export function line(id: string, children: Array<DesignElement | undefined | false | null>, gap: number, extra: Style = {}): DesignElement | undefined {
  return group(id, row(gap, extra), children);
}

/** A flexible region that takes the room left between a header and a footer. */
export function body(id: string, children: Array<DesignElement | undefined | false | null>, extra: Style = {}): DesignElement | undefined {
  return group(id, { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0', 'justify-content': 'center', gap: px(24), ...extra }, children);
}

/** A thin rule as a box: a rule's colour, its thickness, its length. */
export function bar(id: string, length: string, thickness: number, colourName = 'accent'): DesignElement {
  return el(id, 'div', { width: length, height: px(thickness), background: colour(colourName), 'flex-shrink': '0' });
}

/** The slide, page or board number-free footer: a label on the left and a note on the right. Either side may be missing. */
export function footer(id: string, left: DesignElement | undefined, right: DesignElement | undefined): DesignElement | undefined {
  return line(id, [left, right], 24, { 'justify-content': 'space-between', 'align-items': 'baseline' });
}

/** Builds a layout's record with its family and sizes, so each family file stays short. */
export function defineLayout(l: Layout): Layout {
  return l;
}

/** The same element with some style set on top. Used where a layout sets a border or padding on a built element. */
export function withStyle(e: DesignElement | undefined, extra: Style): DesignElement | undefined {
  return e ? { ...e, style: { ...e.style, ...extra } } : undefined;
}
