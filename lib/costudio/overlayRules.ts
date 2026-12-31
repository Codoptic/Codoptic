/**
 * The rules for how a title and a caption look and where they sit, shared by the exported film (words.ts draws them in Chromium) and
 * the editor's player (components/costudio/player). Pure: no node, browser or drawing import, so both sides can read it. Every size
 * is a fraction of the frame (of its width for widths, of its height for heights, of the smaller side for type), so the player and
 * the film agree at any size. Words are never drawn by a picture model; the text is placed here.
 */
import { FORMAT_SIZE, type Format, type Project, type ShotTitle } from './types';

type Brand = Project['brand'];

export interface SafeArea { left: number; right: number; top: number; bottom: number }

/** Fractions of the frame that a title or caption may use. 9:16 keeps clear of the lower fifth and the right edge, where apps draw buttons. */
export function safeArea(format: Format): SafeArea {
  if (format === '9:16') return { left: 0.08, right: 0.12, top: 0.08, bottom: 0.78 };
  if (format === '4:5') return { left: 0.07, right: 0.07, top: 0.06, bottom: 0.88 };
  return { left: 0.06, right: 0.06, top: 0.06, bottom: 0.9 };
}

/** The centre height of a title, as a fraction of the frame height, for each place. */
export function placeY(place: ShotTitle['place'], format: Format): number {
  const a = safeArea(format);
  if (place === 'upper') return a.top + 0.18;
  if (place === 'lower') return Math.min(a.bottom - 0.2, 0.62);
  return 0.5;
}

/** Relative luminance of a #rrggbb colour, as WCAG defines it. */
function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio of two #rrggbb colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** The karaoke colour for the word being said: the accent when it reads on the plate, else the fallback. */
export function highlightFor(accent: string, plate: string, fallback: string): string {
  return contrastRatio(accent, plate) >= 4.5 ? accent : fallback;
}

/** Breaks words into lines no wider than maxChars. A single word longer than that gets a line to itself. */
export function wrapWords(words: string[], maxChars: number): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let width = 0;
  for (const w of words) {
    const next = line.length === 0 ? w.length : width + 1 + w.length;
    if (line.length > 0 && next > maxChars) {
      lines.push(line);
      line = [w];
      width = w.length;
    } else {
      line.push(w);
      width = next;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** How many letters a title line holds before it wraps. Phones get shorter lines. */
export function titleWrap(format: Format): number {
  return format === '9:16' ? 16 : 30;
}

/** A title's lines. The picture shrinks the type until it fits in three lines (see drawOverlays). */
export function titleLines(text: string, maxChars = 30): string[] {
  return wrapWords(text.trim().split(/\s+/).filter(Boolean), maxChars).map((l) => l.join(' '));
}

/** A word of a line of speech, with its time in seconds from the start of the shot. */
export interface SpokenWord { text: string; start: number; end: number }

export interface CaptionCue {
  start: number;
  end: number;
  /** Two lines at most; each line is its words. */
  lines: string[][];
  /** The index, counted over all the words in the cue, of the word being said. Null when no word is marked. */
  hi: number | null;
}

export interface CaptionOptions {
  style: 'plain' | 'bold' | 'karaoke';
  /** The most letters on a line. */
  maxChars: number;
  /** How long a caption stays after its last word, in seconds. */
  holdSeconds: number;
}

/** The caption options the film and the player both use for a shape. */
export function captionOptions(format: Format, style: CaptionOptions['style']): CaptionOptions {
  return { style, maxChars: format === '9:16' ? 22 : 40, holdSeconds: 0.35 };
}

/**
 * Makes the caption cues for a shot. A plain or bold caption holds two lines at most; the next two lines follow as a new cue. A
 * karaoke caption is one cue per word, so the word being said is marked. A cue is never empty of time.
 */
export function captionCues(words: SpokenWord[], opts: CaptionOptions): CaptionCue[] {
  if (words.length === 0) return [];
  const groups: { words: SpokenWord[]; lines: string[][] }[] = [];
  let current: { words: SpokenWord[]; lines: string[][] } = { words: [], lines: [] };
  for (const w of words) {
    const trial = wrapWords([...current.words.map((x) => x.text), w.text], opts.maxChars);
    if (current.words.length > 0 && trial.length > 2) {
      groups.push(current);
      current = { words: [], lines: [] };
    }
    current.words.push(w);
    current.lines = wrapWords(current.words.map((x) => x.text), opts.maxChars);
  }
  if (current.words.length > 0) groups.push(current);

  const cues: CaptionCue[] = [];
  let flat = 0;
  for (const g of groups) {
    const groupEnd = Math.max(...g.words.map((w) => w.end)) + opts.holdSeconds;
    const groupStart = g.words[0]?.start ?? 0;
    if (opts.style !== 'karaoke') {
      cues.push({ start: groupStart, end: Math.max(groupEnd, groupStart + 0.5), lines: g.lines, hi: null });
    } else {
      g.words.forEach((w, i) => {
        const next = g.words[i + 1];
        const end = next ? next.start : groupEnd;
        cues.push({ start: w.start, end: Math.max(end, w.start + 0.2), lines: g.lines, hi: flat + i });
      });
    }
    flat += g.words.length;
  }
  return cues;
}

/** The cue on screen at a time in the shot: the one that started last and has not ended. Null between cues. */
export function cueAt(cues: CaptionCue[], local: number): number {
  let found = -1;
  cues.forEach((c, i) => {
    if (local >= c.start && local < c.end) found = i;
  });
  return found;
}

/** The plate behind a caption or title: the ink colour at a strength that keeps the paper colour readable on a light picture. */
export function plateCss(brand: Brand): string {
  const n = parseInt(brand.ink.replace('#', '').slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.72)`;
}

/** The plate colour as a solid colour, for the contrast check of the karaoke highlight. */
export function plateSolid(brand: Brand): string {
  return brand.ink;
}

/** The colour of the word being said in a karaoke caption, checked against the plate. */
export function captionHighlight(brand: Brand): string {
  return highlightFor(brand.accent, plateSolid(brand), brand.paper);
}

/**
 * The caption box, as fractions of the frame. Type is a share of the smaller side (so a phone and a landscape frame agree); the
 * plate's padding is in ems of the type, and its corner radius and offset are shares of the width or height.
 */
export interface CaptionBox {
  /** Type size as a share of the smaller side of the frame. */
  typeShare: number;
  weight: number;
  lineHeight: number;
  /** Plate padding, in ems of the type: across, and up and down. */
  padX: number;
  padY: number;
  /** Corner radius as a share of the frame width. */
  radiusShare: number;
  /** Distance from the bottom edge as a share of the frame height. */
  bottomShare: number;
}

export function captionBox(format: Format, style: CaptionOptions['style']): CaptionBox {
  return {
    typeShare: format === '9:16' ? 0.058 : 0.046,
    weight: style === 'plain' ? 500 : 800,
    lineHeight: 1.25,
    padX: 0.6,
    padY: 0.3,
    radiusShare: 0.01,
    bottomShare: 1 - safeArea(format).bottom,
  };
}

/** The title box, as fractions of the frame: type as a share of the height, the plate's padding and corner as shares of the width. */
export interface TitleBox {
  typeShareOfHeight: number;
  lineHeight: number;
  padXShare: number;
  padYShare: number;
  radiusShare: number;
  /** The widest a title plate may be, as a share of the frame width. */
  maxWidthShare: number;
}

export function titleBox(): TitleBox {
  return { typeShareOfHeight: 0.075, lineHeight: 1.08, padXShare: 0.03, padYShare: 0.02, radiusShare: 0.012, maxWidthShare: 0.8 };
}

/** The size of a frame in pixels for a shape, the whole or half (a draft). The same rounding the film uses. */
export function frameSize(format: Format, draft: boolean): { width: number; height: number } {
  const size = FORMAT_SIZE[format];
  return draft
    ? { width: Math.round(size.width / 2 / 2) * 2, height: Math.round(size.height / 2 / 2) * 2 }
    : { width: size.width, height: size.height };
}
