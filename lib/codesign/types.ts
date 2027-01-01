/**
 * Codesign's document: boards on an endless canvas, each a tree of elements with stable ids.
 *
 * The tree is the source, not HTML text. A person's drag and the agent's change are the same small operations on it, so
 * neither overwrites the other: an operation names the element it changes, and one that no longer fits is refused with the
 * present state rather than guessed. HTML goes in when the agent writes a board (parsed and cleaned) and comes out for the
 * preview and the exports.
 */

export type BoardKind = 'screen' | 'slide' | 'document' | 'poster' | 'social' | 'free';

/** Tags an element may have. Anything else is refused when HTML is read. Scripts, frames and event attributes never pass. */
export const ELEMENT_TAGS = [
  'div', 'section', 'header', 'footer', 'main', 'nav', 'article', 'aside', 'figure', 'figcaption',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'strong', 'em', 'u', 's', 'small', 'sup', 'sub', 'br', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'a', 'button', 'input', 'textarea', 'select', 'option', 'label', 'form',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'img', 'video',
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath',
] as const;
export type ElementTag = (typeof ELEMENT_TAGS)[number];

/** What a press does in Play. Declared, never code, so a design is safe to open and to share. */
export type Interaction =
  | { on: 'press'; do: 'go'; board: string; motion?: 'none' | 'fade' | 'slide' }
  | { on: 'press'; do: 'back' }
  | { on: 'press'; do: 'toggle' | 'show' | 'hide'; element: string }
  /** Sets one of the design's named states, such as tab = "prices". Elements with `when` follow it. */
  | { on: 'press' | 'change'; do: 'set'; state: string; value: string }
  | { on: 'press'; do: 'open'; href: string };

/** The data behind a chart drawn in a design: its kind, labels, series, unit and the colour of each series or point. */
export interface ChartSpec {
  kind: 'bars' | 'line' | 'donut';
  labels: string[];
  series: Array<{ name: string; values: number[] }>;
  unit?: string;
  colours: string[];
}

export interface DesignElement {
  /** Never reused and never changed for the life of the element, also when the agent rewrites what surrounds it. */
  id: string;
  tag: ElementTag;
  /** What the Layers list shows. Unset means a name made from the tag and the words. */
  name?: string;
  /** Inline CSS in kebab-case. A value may be a token: var(--colour-accent). */
  style: Record<string, string>;
  /** Allow-listed attributes only: href, src, alt, type, placeholder, value, colspan, d, viewBox and the like. */
  attrs?: Record<string, string>;
  children: DesignNode[];
  locked?: boolean;
  hidden?: boolean;
  interactions?: Interaction[];
  /** Shown only while a named state has this value. */
  when?: { state: string; is: string };
  /** A chart's numbers, kept with it so the PowerPoint export can write a native, editable chart. Set by the chart builders only. */
  chart?: ChartSpec;
  /** An empty place for a picture; its words say which. A dropped picture fills it. */
  slot?: string;
  /** This element is a copy of a shared component; `overrides` are its own changes, by the component's element id. */
  component?: { id: string; overrides?: Record<string, { text?: string; style?: Record<string, string>; hidden?: boolean }> };
}

export type DesignNode = DesignElement | { text: string };

/** The words and choices a layout board was filled with. */
export interface FillRecord {
  layout: string;
  theme: string;
  size: string;
  content: Record<string, unknown>;
  /** Slots whose words are sample words the brief did not give. Listed once for the person to check. */
  samples?: string[];
}

export interface Board {
  id: string;
  name: string;
  page: string;
  kind: BoardKind;
  /** The frame on the canvas, in CSS pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  root: DesignElement;
  /** Fluid boards grow in height with their content; fixed boards cut at the frame. */
  fluid?: boolean;
  locked?: boolean;
  /** Speaker notes on a slide. */
  notes?: string;
  /** How a board built from a layout was filled: the layout, theme, size and words. Kept so a layout switch keeps the words. */
  fill?: FillRecord;
  guides?: Guide[];
}

export type Guide =
  | { kind: 'columns' | 'rows'; count: number; gutter: number; margin: number; hidden?: boolean }
  | { kind: 'grid'; size: number; hidden?: boolean }
  | { kind: 'line'; axis: 'x' | 'y'; at: number; hidden?: boolean };

/** Things on the bare canvas, outside any board. They are never exported with a board. */
export interface CanvasNote {
  id: string;
  page: string;
  kind: 'sticky' | 'title' | 'section' | 'arrow' | 'pen' | 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  colour?: 'grey' | 'red' | 'orange' | 'green' | 'teal' | 'blue' | 'purple' | 'pink' | 'yellow';
  /** The line of an arrow or a pen stroke, in points relative to x and y. */
  points?: Array<[number, number]>;
  asset?: string;
}

export interface Token {
  /** A CSS custom property without the dashes, such as colour-accent, space-3 or type-title-size. */
  name: string;
  value: string;
  kind: 'colour' | 'space' | 'radius' | 'font' | 'size' | 'shadow' | 'other';
  label?: string;
}

/** A control the agent offers for a value used in many places, such as density or the accent colour. */
export type Tweak =
  | { id: string; label: string; token: string; control: 'colour'; options?: string[] }
  | { id: string; label: string; token: string; control: 'range'; min: number; max: number; step: number; unit: string }
  | { id: string; label: string; token: string; control: 'choice'; options: Array<{ label: string; value: string }> }
  | { id: string; label: string; state: string; control: 'switch'; on: string; off: string };

export interface Comment {
  id: string;
  board: string;
  /** The element it is pinned to; unset means the board. A comment outlives its element and says so. */
  element?: string;
  /** Where in the board, 0 to 1 of its width and height. */
  at: [number, number];
  text: string;
  by: Author;
  createdAt: number;
  resolvedAt?: number;
  replies: Array<{ text: string; by: Author; at: number }>;
}

export interface Design {
  format: 1;
  id: string;
  title: string;
  /** Raised by one with every accepted change. */
  revision: number;
  pages: Array<{ id: string; name: string }>;
  /** Back to front. */
  boards: Board[];
  notes: CanvasNote[];
  tokens: Token[];
  tweaks: Tweak[];
  /** Named states for Play, with the value each starts at. */
  states: Record<string, string>;
  components: Array<{ id: string; name: string; root: DesignElement }>;
  comments: Comment[];
  /** Files in the design's own folder, by id. Nothing is loaded from anywhere else. */
  /** `family`, `weight` and `style` apply to a font (woff2): the face the design names in font-family. */
  assets: Record<string, { file: string; mime: string; name: string; w?: number; h?: number; family?: string; weight?: string; style?: string }>;
  createdAt: number;
  updatedAt: number;
}

export type Author = 'person' | 'agent';

/** Where something is put: inside a parent, before the child at `index` (the end when unset). */
export interface Place {
  parent: string;
  index?: number;
}

/** Every change to a design. A list of them is applied together or not at all. */
export type DesignOp =
  | { op: 'text'; board: string; id: string; text: string }
  /** An empty value removes the property. */
  | { op: 'style'; board: string; id: string; set: Record<string, string> }
  | { op: 'attrs'; board: string; id: string; set: Record<string, string> }
  /** `null` for `interactions` or `when` takes the property away (JSON cannot carry `undefined`). */
  | { op: 'props'; board: string; id: string; set: Partial<Pick<DesignElement, 'name' | 'locked' | 'hidden' | 'slot'>> & { interactions?: Interaction[] | null; when?: DesignElement['when'] | null } }
  | { op: 'insert'; board: string; at: Place; element: DesignElement }
  | { op: 'move'; board: string; id: string; at: Place }
  | { op: 'remove'; board: string; id: string }
  | { op: 'replace'; board: string; id: string; element: DesignElement }
  | { op: 'board.add'; board: Board; index?: number }
  | { op: 'board.set'; board: string; set: Partial<Omit<Board, 'id' | 'root'>> }
  | { op: 'board.order'; order: string[] }
  | { op: 'board.remove'; board: string }
  | { op: 'note.put'; note: CanvasNote; index?: number }
  | { op: 'note.remove'; id: string }
  | { op: 'page.put'; page: { id: string; name: string }; index?: number }
  | { op: 'page.remove'; id: string }
  | { op: 'token.put'; token: Token; index?: number }
  | { op: 'token.remove'; name: string }
  | { op: 'tweak.put'; tweak: Tweak; index?: number }
  | { op: 'tweak.remove'; id: string }
  | { op: 'state.put'; name: string; value: string }
  | { op: 'state.remove'; name: string }
  | { op: 'component.put'; component: Design['components'][number]; index?: number }
  | { op: 'component.remove'; id: string }
  | { op: 'comment.put'; comment: Comment; index?: number }
  | { op: 'comment.remove'; id: string }
  | { op: 'asset.put'; id: string; asset: Design['assets'][string] }
  | { op: 'asset.remove'; id: string }
  | { op: 'title'; title: string };

export interface ChangeRequest {
  /** The revision the sender last saw. An older one is accepted when nothing it touches has changed since. */
  base: number;
  by: Author;
  ops: DesignOp[];
  /** Shown in History, such as "Moved the button". */
  label?: string;
  /** Changes with the same key in quick succession are one step for Undo, such as one drag. */
  merge?: string;
  /** Names what a retry must not apply twice. */
  requestId: string;
  /** Saves the design as it was before this change, as a named version, in the same step: only when the change goes in. */
  versionBefore?: string;
}

export type ChangeResult =
  | { ok: true; revision: number; applied: DesignOp[] }
  /** `stale` names what changed meanwhile, with the present state, so the sender can redo its change on it. */
  | { ok: false; why: 'stale'; revision: number; touched: string[]; design: Design }
  | { ok: false; why: 'gone' | 'locked' | 'invalid'; detail: string; revision: number };

/** One accepted change, with the operations that take it back. Undo is a new change, so History never loses anything. */
export interface HistoryEntry {
  revision: number;
  at: number;
  by: Author;
  label: string;
  ops: DesignOp[];
  undo: DesignOp[];
  merge?: string;
  requestId: string;
  /** Set when this entry takes back another. */
  undoes?: number;
  /** Set when this entry plays back an undone one. */
  redoes?: number;
  /** Every element, board or other item the change read or changed, with what sits under the ones it removed or moved. Conflicts are checked on this. */
  touched?: string[];
}

/** A place in History the person or the agent gave a name. */
export interface Version {
  id: string;
  name: string;
  revision: number;
  at: number;
  by: Author;
}

/** Where every element of a board was drawn, measured in the preview. The checks and the PowerPoint export read it. */
export interface BoardBoxes {
  board: string;
  revision: number;
  boxes: Record<string, { x: number; y: number; w: number; h: number; scrollW: number; scrollH: number; lines?: number; broken?: string[]; font?: string; size?: number; colour?: string; behind?: string; lastWords?: number; card?: string; spill?: number }>;
}

export interface Finding {
  rule: 'overflow' | 'outside' | 'overlap' | 'contrast' | 'small-text' | 'small-target' | 'placeholder' | 'stray-value' | 'empty' | 'font' | 'image' | 'link' | 'composition' | 'spacing' | 'footer-name' | 'covered' | 'edge' | 'word-split' | 'clipped' | 'empty-page';
  level: 'fault' | 'advice';
  board: string;
  element?: string;
  /** One plain sentence with the number that failed. */
  text: string;
}

/** The longest name a person can give a saved point. The History box and the route both read it. */
export const VERSION_NAME_MAX = 200;
