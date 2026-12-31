/**
 * A new design: one page, the light colours from DESIGN.md as tokens, and optionally one board of a kind. Pure.
 * The sizes are the usual ones for each kind; a person changes them on the canvas.
 */
import type { Board, BoardKind, Design, DesignElement } from './types';

/** A blank board of a size, for a design that starts empty. Its root is the paper and ink of the house look, with room to write. */
export function blankBoard(size: { label: string; w: number; h: number; kind?: BoardKind }, page: string): Board {
  const root: DesignElement = {
    id: 'root',
    tag: 'div',
    style: {
      width: `${size.w}px`,
      height: `${size.h}px`,
      background: 'var(--colour-paper)',
      color: 'var(--colour-ink)',
      'font-family': 'var(--font-sans)',
      display: 'flex',
      'flex-direction': 'column',
      padding: '64px',
      'box-sizing': 'border-box',
    },
    children: [],
  };
  return { id: 'board-1', name: `${size.label} 1`, page, kind: size.kind ?? 'free', x: 0, y: 0, w: size.w, h: size.h, root };
}


/** `empty` makes a design with no boards. Other values make one board of that kind. */
export type TemplateKind = 'empty' | BoardKind;

const SIZES: Record<BoardKind, { w: number; h: number; name: string }> = {
  screen: { w: 1440, h: 900, name: 'Screen' },
  slide: { w: 1920, h: 1080, name: 'Slide' },
  document: { w: 794, h: 1123, name: 'Page' },
  poster: { w: 1080, h: 1350, name: 'Poster' },
  social: { w: 1080, h: 1080, name: 'Post' },
  free: { w: 1200, h: 800, name: 'Board' },
};

export const DEFAULT_TOKENS: Design['tokens'] = [
  { name: 'colour-paper', value: '#ffffff', kind: 'colour', label: 'Paper' },
  { name: 'colour-ink', value: '#12141c', kind: 'colour', label: 'Ink' },
  { name: 'colour-muted', value: '#565b6b', kind: 'colour', label: 'Muted text' },
  { name: 'colour-accent', value: '#1f3fe0', kind: 'colour', label: 'Accent' },
  { name: 'font-sans', value: 'Inter, system-ui, sans-serif', kind: 'font', label: 'Text font' },
];

export function isTemplateKind(value: unknown): value is TemplateKind {
  return value === 'empty' || (typeof value === 'string' && value in SIZES);
}

export function newDesign(id: string, title: string, kind: TemplateKind, now: number): Design {
  const boards: Board[] = [];
  if (kind !== 'empty') {
    const size = SIZES[kind];
    const root: DesignElement = {
      id: 'root',
      tag: 'div',
      style: {
        width: `${size.w}px`,
        height: `${size.h}px`,
        background: 'var(--colour-paper)',
        color: 'var(--colour-ink)',
        'font-family': 'var(--font-sans)',
        display: 'flex',
        'flex-direction': 'column',
        padding: '64px',
        'box-sizing': 'border-box',
      },
      children: [],
    };
    boards.push({ id: 'board-1', name: `${size.name} 1`, page: 'page-1', kind, x: 0, y: 0, w: size.w, h: size.h, root });
  }
  return {
    format: 1,
    id,
    title,
    revision: 0,
    pages: [{ id: 'page-1', name: 'Page 1' }],
    boards,
    notes: [],
    tokens: DEFAULT_TOKENS.map((t) => ({ ...t })),
    tweaks: [],
    states: {},
    components: [],
    comments: [],
    assets: {},
    createdAt: now,
    updatedAt: now,
  };
}
