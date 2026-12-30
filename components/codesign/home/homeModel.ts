/** What the Design home offers: the kinds, the examples that fill the box, blank sizes, and the search. Pure, so it is tested alone. */
import type { Board, BoardKind, DesignElement } from '@/lib/codesign/types';

export interface KindChoice {
  id: string;
  label: string;
  hint: string;
  /** The board kind a new design of this choice starts with. */
  board: BoardKind;
}

/** Six choices in plain words. Web page and app screens both start as screen boards; the box's words say which one is meant. */
export const KIND_CHOICES: KindChoice[] = [
  { id: 'slide', label: 'Slides', hint: 'A deck you can present', board: 'slide' },
  { id: 'document', label: 'Document', hint: 'Pages of text and pictures', board: 'document' },
  { id: 'web', label: 'Web page', hint: 'A page for a browser, at desktop, tablet and phone widths', board: 'screen' },
  { id: 'app', label: 'App screens', hint: 'Phone and desktop screens that link together', board: 'screen' },
  { id: 'poster', label: 'Poster', hint: 'One large board for print or a screen', board: 'poster' },
  { id: 'social', label: 'Social picture', hint: 'A square picture for a post', board: 'social' },
];

export const DEFAULT_KIND = 'app';

export function kindChoice(id: string): KindChoice {
  return KIND_CHOICES.find((k) => k.id === id) ?? KIND_CHOICES[0]!;
}

export interface Example {
  kind: string;
  text: string;
}

/** Examples that fill the box. Each is a sentence a person could type, with the kind it suits. */
export const EXAMPLES: Example[] = [
  { kind: 'slide', text: 'A pitch deck of eight slides for a coffee subscription, with a bold accent colour' },
  { kind: 'app', text: 'Log-in and sign-up screens for a bike-sharing app, designed for a phone first' },
  { kind: 'document', text: 'A one-page product brief for a warehouse scheduling tool, with a short summary and a risks list' },
  { kind: 'web', text: 'A landing page for a local bakery, with the menu, opening hours and a visit form' },
  { kind: 'poster', text: 'A summer music festival poster with the line-up, dates and a ticket link' },
  { kind: 'social', text: 'A square post announcing a community clean-up on Saturday morning' },
];

export interface BlankSize {
  id: string;
  label: string;
  w: number;
  h: number;
}

export const BLANK_SIZES: BlankSize[] = [
  { id: 'desktop', label: 'Desktop', w: 1440, h: 900 },
  { id: 'tablet', label: 'Tablet', w: 768, h: 1024 },
  { id: 'phone', label: 'Phone', w: 390, h: 844 },
  { id: 'slide', label: 'Slide 16:9', w: 1920, h: 1080 },
  { id: 'a4', label: 'A4 page', w: 794, h: 1123 },
  { id: 'square', label: 'Square post', w: 1080, h: 1080 },
  { id: 'story', label: 'Story', w: 1080, h: 1920 },
];

/** A title from the first words of the box, with no more than eight words and no stray punctuation at the end. */
export function titleFromPrompt(prompt: string): string {
  const words = prompt.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 8).join(' ');
  const cleaned = words.replace(/[\s.,;:!?-]+$/g, '').slice(0, 80);
  return cleaned || 'Untitled design';
}

/** One empty board of a blank size, in the same shape the templates use. */
export function blankBoard(size: BlankSize, page: string): Board {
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
  return { id: 'board-1', name: `${size.label} 1`, page, kind: 'free', x: 0, y: 0, w: size.w, h: size.h, root };
}

export interface SearchableDesign {
  title: string;
}

/** Designs whose title contains every word typed, ignoring case. An empty search keeps all. */
export function filterDesigns<T extends SearchableDesign>(designs: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return designs;
  return designs.filter((d) => words.every((w) => d.title.toLowerCase().includes(w)));
}
