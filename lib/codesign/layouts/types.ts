/**
 * Types for the layout library: boards that a person or a small model fills with words, pictures, numbers and tables.
 * A layout is a composition with named slots. Filling it returns the design's own elements (types.ts), nothing else.
 */
import type { BoardKind, DesignElement } from '../types';

export type Family = 'slide' | 'report' | 'poster' | 'social' | 'phone' | 'web' | 'dashboard' | 'price' | 'certificate';

export type SizeKey = 'slide' | 'page' | 'page-landscape' | 'poster' | 'poster-wide' | 'square' | 'upright' | 'story' | 'wide' | 'phone' | 'web' | 'web-phone' | 'screen';

/** One type scale per board family. Social has one per size, because a wide banner is not a story. */
export type ScaleKey = 'slide' | 'page' | 'poster' | 'poster-wide' | 'social-square' | 'social-story' | 'social-wide' | 'phone' | 'web' | 'web-phone';

export interface SizeSpec {
  key: SizeKey;
  name: string;
  /** CSS px. A fluid board has a starting height and grows with its content. */
  w: number;
  h: number;
  fluid?: boolean;
  kind: BoardKind;
  scale: ScaleKey;
  /** Outer margin. Never less than 5% of the short side. */
  margin: number;
  gutter: number;
}

/** The roles words play. Each family gives every role its own size. */
export type Role = 'hero' | 'title' | 'heading' | 'lead' | 'body' | 'small' | 'label' | 'figure' | 'quote';
export type Face = 'display' | 'body' | 'mono';

export interface RoleStyle {
  size: number;
  line: number;
  face: Face;
  /** Overrides the theme's weight for the role's face. */
  weight?: number;
  /** In em. Overrides the theme's tracking for the role's face. */
  tracking?: number;
  caps?: boolean;
}

export type ScaleTable = Record<Role, RoleStyle>;

export type Shape = 'round' | 'angular' | 'ruled' | 'playful';

export type Mood = 'serious' | 'playful' | 'calm' | 'bold' | 'technical';

export interface Theme {
  id: string;
  name: string;
  mode: 'light' | 'dark';
  mood: Mood[];
  /** The shape language every part of the theme uses: round (soft corners, pills), angular (square, sharp), ruled (hairlines, a grid), playful (discs, arches). */
  shape: Shape;
  /** Plain words for what the theme feels like, for the model and the gallery. */
  feel: string;
  colours: {
    /** The board background. */
    paper: string;
    /** Cards and panels on the paper. */
    surface: string;
    ink: string;
    muted: string;
    line: string;
    accent: string;
    onAccent: string;
    accent2: string;
    onAccent2: string;
    accent3: string;
    onAccent3: string;
    /** An error: words and marks that say something is wrong. Passes 4.5 to 1 on paper and surface. */
    danger: string;
    /** Six chart colours, each clearly visible on the paper (3:1 or more). */
    chart: string[];
  };
  fonts: { display: string; body: string; mono: string };
  /** Weight and tracking for the display and body faces. */
  face: { display: { weight: number; tracking: number }; body: { weight: number; tracking: number } };
  radius: { sm: number; md: number; lg: number; pill: number };
  /** Line weights in px. */
  weight: { hairline: number; rule: number; heavy: number };
}

export interface TextSlot {
  kind: 'text';
  name: string;
  required: boolean;
  hint: string;
  /** Characters that fit at the largest size. Up to two steps down the type scale may hold more. */
  max: number;
  role?: Role;
  /** A fixed list of choices, not words: the value picks a design option and is never printed on the board. */
  choices?: readonly string[];
}
export interface ListSlot {
  kind: 'list';
  name: string;
  required: boolean;
  hint: string;
  /** Characters per item, at the largest size. */
  max: number;
  items: [number, number];
}
export interface FigureSlot {
  kind: 'figure';
  name: string;
  required: boolean;
  hint: string;
  /** Characters of the number itself, at the largest size. The label has its own limit. */
  max: number;
  labelMax: number;
  /** The value is a figure or a price: a number, with an optional sign, currency or unit. Words are refused in it. */
  numeric?: boolean;
  /** One figure, or a row of this many (2 to 6). */
  items?: [number, number];
}
export interface PictureSlot {
  kind: 'picture';
  name: string;
  required: boolean;
  hint: string;
}
export interface ChartSlot {
  kind: 'chart';
  name: string;
  required: boolean;
  hint: string;
  points: [number, number];
}
export interface TableSlot {
  kind: 'table';
  name: string;
  required: boolean;
  hint: string;
  columns: [number, number];
  rows: [number, number];
  /** Characters per cell. */
  max: number;
  /** The column (from 0) that holds a price: words with no price in them are refused there. */
  priceColumn?: number;
}
export type SlotSpec = TextSlot | ListSlot | FigureSlot | PictureSlot | ChartSlot | TableSlot;

export interface ChartData {
  kind: 'bars' | 'line' | 'donut';
  labels: string[];
  values: number[];
  unit?: string;
  /** A short title saying what the chart shows, drawn above it. */
  title?: string;
  /** Optional extra series for a line chart, each the same length as labels. Two or more get a legend. */
  series?: Array<{ name: string; values: number[] }>;
}
export interface TableData {
  columns: string[];
  rows: string[][];
}
export interface PictureData {
  /** The id of a picture already in the design's assets. */
  asset: string;
  alt: string;
}
export interface FigureData {
  value: string;
  label: string;
}

export type Content = Record<string, unknown>;

export interface Layout {
  id: string;
  family: Family;
  sizes: SizeKey[];
  defaultSize: SizeKey;
  /** What it is for, in one line. */
  purpose: string;
  /** When not to use it, in one line. */
  avoidWhen: string;
  /** Dense layouts carry data or many words; open ones carry one idea. Rhythm alternates them. */
  density: 'open' | 'dense';
  /** A quiet layout is one that carries very little on purpose (a closing line, a divider). It is exempt from the coverage rule. */
  quiet?: boolean;
  /** The background a slide shows: a deck never repeats a background back to back. Split is two colours side by side. */
  ground?: 'paper' | 'accent' | 'ink' | 'picture' | 'split';
  slots: SlotSpec[];
  build(c: BuildCtx): DesignElement;
}

/** What a layout's build function sees: the theme, the size, the scale and the content with its steps. */
export interface BuildCtx {
  theme: Theme;
  size: SizeSpec;
  scale: ScaleTable;
  content: Content;
  /** Type steps down per text slot, 0 to 2. */
  steps: Record<string, number>;
  has(name: string): boolean;
  text(name: string, role?: Role, o?: TextOpts): DesignElement | undefined;
  figures(name: string, o?: FigureOpts): DesignElement[];
  list(name: string, role?: Role, o?: TextOpts): DesignElement[];
  picture(name: string, o?: PictureOpts): DesignElement | undefined;
  chart(name: string, o?: ChartOpts): DesignElement | undefined;
  table(name: string, o?: TableOpts): DesignElement | undefined;
}

export interface TextOpts {
  colour?: string;
  align?: 'left' | 'center' | 'right';
  weight?: number;
  /** Keeps the element when the text is missing (for a fixed slot with a placeholder style). Not used for content. */
  tag?: string;
  extra?: Record<string, string>;
  id?: string;
}
export interface FigureOpts {
  colour?: string;
  align?: 'left' | 'center' | 'right';
  /** The role of the number. Default: figure. */
  role?: Role;
  /** The role of the label under it. Default: small. */
  labelRole?: Role;
  /** Extra style for the number only (a fitted size, for one). */
  valueExtra?: Record<string, string>;
  labelColour?: string;
  id?: string;
}
export interface PictureOpts {
  fit?: 'cover' | 'contain';
  position?: string;
  extra?: Record<string, string>;
  id?: string;
}
export interface ChartOpts {
  width: number;
  height: number;
  /** Chart colours from the theme by index, or a colour of the layout's choice. */
  colours?: string[];
  extra?: Record<string, string>;
  id?: string;
}
export interface TableOpts {
  extra?: Record<string, string>;
  id?: string;
  /** Smaller type and tight rows, so up to ten rows fit beneath a title. */
  dense?: boolean;
  /** Body type in px for a dense table. Missing, it is 16 px (12 pt). */
  bodySize?: number;
  /** Space above and below each row in px for a dense table. Missing, it is 8 px. */
  rowPad?: number;
}

export interface FillOk {
  ok: true;
  layout: string;
  theme: string;
  size: SizeKey;
  kind: BoardKind;
  w: number;
  h: number;
  fluid: boolean;
  root: DesignElement;
  /** Design tokens the layout uses. Merge them into the design's token list. */
  tokens: Array<{ name: string; value: string; kind: 'colour' | 'font' | 'size' | 'space' | 'radius' | 'other' }>;
  /** Type steps used per text slot. Zero is the largest. */
  steps: Record<string, number>;
  /** Optional slots left out because they were empty. */
  omitted: string[];
}
export interface FillFail {
  ok: false;
  layout: string;
  /** One line per problem, each saying what to change. */
  errors: string[];
}
export type FillResult = FillOk | FillFail;
