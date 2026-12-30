/** What the Design home offers: the kinds, the examples that fill the box, blank sizes, and the search. Pure, so it is tested alone. */
import type { Board, BoardKind, DesignElement, DesignOp } from '@/lib/codesign/types';

export interface KindChoice {
  id: string;
  label: string;
  hint: string;
  /** The board kind a new design of this choice starts with. */
  board: BoardKind;
}

/** Six choices in plain words. Web page and app screens both start as screen boards; the box's words say which one is meant. */
export const AUTO_CHOICE: KindChoice = { id: 'auto', label: 'Auto', hint: 'Works out the kind from your words', board: 'screen' };

export const KIND_CHOICES: KindChoice[] = [
  AUTO_CHOICE,
  { id: 'slide', label: 'Slides', hint: 'A deck you can present', board: 'slide' },
  { id: 'document', label: 'Document', hint: 'Pages of text and pictures', board: 'document' },
  { id: 'web', label: 'Web page', hint: 'A page for a browser, at desktop, tablet and phone widths', board: 'screen' },
  { id: 'app', label: 'App screens', hint: 'Phone and desktop screens that link together', board: 'screen' },
  { id: 'poster', label: 'Poster', hint: 'One large board for print or a screen', board: 'poster' },
  { id: 'social', label: 'Social picture', hint: 'A square picture for a post', board: 'social' },
];

/** Auto works the kind out from the words; the six others override it. Nothing but Auto is chosen by default. */
export const DEFAULT_KIND = 'auto';

export function kindChoice(id: string): KindChoice {
  return KIND_CHOICES.find((k) => k.id === id) ?? AUTO_CHOICE;
}

/** Each word that signals a kind, most specific first. The first kind whose word appears wins. */
const KIND_WORDS: Array<[string, RegExp]> = [
  ['social', /\b(instagram|social|post|story|square|tweet|linkedin post|banner)\b/i],
  ['poster', /\b(poster|flyer|print|billboard|a3|a2)\b/i],
  ['slide', /\b(slides?|deck|presentation|pitch|keynote)\b/i],
  ['document', /\b(document|report|letter|brief|memo|proposal|one-pager|essay|a4)\b/i],
  ['web', /\b(web ?page|website|web site|landing page|homepage|home page|browser)\b/i],
  ['app', /\b(app|apps|screens?|phone|mobile|login|sign-?up|onboarding|dashboard|flow)\b/i],
];

/** The kind a sentence asks for. With no signal, an app screen: the most general kind that opens as a board. */
export function inferKind(prompt: string): string {
  for (const [id, pattern] of KIND_WORDS) if (pattern.test(prompt)) return id;
  return 'app';
}

/** The kind a box choice means for a new design: Auto reads the words, the others are used as chosen. */
export function resolveKind(choice: string, prompt: string): string {
  return choice === 'auto' ? inferKind(prompt) : choice;
}

/**
 * The changes that make a screen board into the kind the person chose. Web page is a fluid board: it keeps the desktop width and
 * grows in height, as the agent and the exports already read `fluid`. App screens are a phone-sized frame. Other kinds need none.
 */
export function kindOps(choice: string, boardId: string): DesignOp[] {
  if (choice === 'web') {
    return [
      { op: 'board.set', board: boardId, set: { fluid: true } },
      { op: 'style', board: boardId, id: 'root', set: { width: '100%', height: 'auto', 'min-height': '900px' } },
    ];
  }
  if (choice === 'app') {
    return [
      { op: 'board.set', board: boardId, set: { w: 390, h: 844 } },
      { op: 'style', board: boardId, id: 'root', set: { width: '390px', height: '844px' } },
    ];
  }
  return [];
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

/** The sample design that shows what an example makes. Social has no sample yet, so its example has a stand-in. */
const SAMPLE_FOR_KIND: Record<string, string | null> = { slide: 'deck', app: 'app', document: 'report', web: 'landing', poster: 'poster', social: null };

export function exampleSample(kind: string): string | null {
  return SAMPLE_FOR_KIND[kind] ?? null;
}

/** The picture of an example, drawn from its sample by the server, or null when there is none. */
export function examplePictureUrl(kind: string): string | null {
  const sample = exampleSample(kind);
  return sample ? `/api/codesign/examples/${sample}` : null;
}

/**
 * When a design was last edited, in plain words: today, yesterday, then "3 days ago" for the rest of the week, then the date.
 * Days are counted on the calendar, so a design edited at 11pm last night is yesterday, whatever the hour is now.
 */
export function editedWords(updatedAt: number, now: number): string {
  const day = (t: number) => {
    const d = new Date(t);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = Math.round(day(now) - day(updatedAt));
  if (days <= 0) return 'edited today';
  if (days === 1) return 'edited yesterday';
  if (days < 7) return `edited ${days} days ago`;
  return `edited ${new Date(updatedAt).toLocaleDateString('en-AU')}`;
}
