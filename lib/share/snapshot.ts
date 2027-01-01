/**
 * The finished copy a shared link shows. Built from the allow-list, never from the design itself: only the chosen boards, with
 * their names, sizes, looks, pictures and fonts they use, and the links between chosen boards. Everything else stays on the
 * Mac: speaker notes, comments, history, other boards, file names, picture metadata, layer names, guides and fill records.
 * Elements, boards and pictures are renumbered (e1, b1, a1), so no id of the design is in the copy. Pure: no Node imports.
 */
import { writeHtml } from '@/lib/codesign/html';
import { ASSET_MIME_SET, ATTR_SET, CSS_PROPS, assetIdsIn, attrProblem, cssValueProblem } from '@/lib/codesign/allow';
import type { Board, BoardKind, Design, DesignElement, DesignNode, Interaction } from '@/lib/codesign/types';

/** The most a snapshot may hold, as JSON with its pictures inside. */
export const SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024;
const TEXT_MAX = 20_000;
const FAMILY_OK = /^[A-Za-z0-9 _-]{1,60}$/;
/**
 * Attributes a shared copy does not keep, each with the reason. Every other attribute the design may hold (ATTR_SET) is kept,
 * so a drawing keeps its fill, stroke, place and size. A new allowed attribute reaches the copy unless it is written here.
 */
export const LEFT_OUT_ATTRS: ReadonlyMap<string, string> = new Map([
  ['href', 'A link: renumbered to the copy’s own ids in its own step (rewriteLinks).'],
  ['src', 'A picture: replaced by the copy’s own picture id in its own step.'],
  ['name', 'The name of a form field: the owner’s own naming, which no visitor sees.'],
  ['data-sample', 'Marks words made up as samples, for the owner’s check. The copy shows the words, not the mark.'],
  ['data-chart', 'The numbers a chart was drawn from. The copy keeps the drawn chart; the numbers stay on this Mac.'],
]);
/**
 * Attributes a shared copy keeps: ATTR_SET without the ones left out above. A test checks that the two make ATTR_SET.
 * A url(#id) in fill, stroke or clip-path is kept as the design has it. The design keeps no element id (id is not in ATTR_SET), so
 * such a gradient or clip path draws nothing, in the design and in the copy alike.
 */
export const KEPT_ATTRS: ReadonlySet<string> = new Set([...ATTR_SET].filter((name) => !LEFT_OUT_ATTRS.has(name)));

export class ShareTooLarge extends Error {
  constructor() {
    super('This design is too large to share. Share fewer boards or smaller pictures.');
  }
}

/** A picture or font as the caller reads it from the design's own folder. Bytes only go in as base64. */
export interface AssetBytes {
  mime: string;
  base64: string;
  family?: string;
  weight?: string;
  style?: string;
}

export type AssetReader = (assetId: string) => AssetBytes | null;

export interface ShareBoard {
  id: string;
  name: string;
  kind: BoardKind;
  w: number;
  h: number;
  /** The board's markup, written by the same writer the preview uses. Pictures are inline data. */
  html: string;
  /** Play rules of the board's elements (the same shape Play uses), renumbered and kept only between chosen boards. */
  play: Record<string, PlayEntry>;
}

/** One element's play rules. Ids are the copy's ids; a press to a board or element that is not in the copy is not sent at all. */
export interface PlayEntry {
  when?: { state: string; is: string };
  interactions?: PlayAction[];
}

export type PlayAction =
  | { on: 'press'; do: 'go'; board: string; motion?: 'none' | 'fade' | 'slide' }
  | { on: 'press'; do: 'back' }
  | { on: 'press'; do: 'toggle' | 'show' | 'hide'; element: string }
  | { on: 'press' | 'change'; do: 'set'; state: string; value: string };

export interface ShareSnapshot {
  format: 1;
  title: string;
  /** The design's revision when this copy was made. The panel compares it with the design to say the link is older. */
  revision: number;
  createdAt: number;
  /** Tokens and fonts the chosen boards use, and the pictures as custom properties. One stylesheet. */
  css: string;
  boards: ShareBoard[];
  /** The design's states the chosen boards use only, renumbered (s1, s2 ...), with the starting value. Never shown as text. */
  states: Array<{ id: string; start: string }>;
}

interface Context {
  nextElement: number;
  /** Original element id to its new id, for links inside a board. */
  elements: Map<string, string>;
  /** Original board id to its new id, for links between chosen boards. */
  boards: Map<string, string>;
  /** Original asset id to its new id. */
  assetIds: Map<string, string>;
  /** Keyed by the new asset id. */
  assets: Map<string, AssetBytes>;
  readAsset: AssetReader;
  /** Token names the chosen boards use. */
  tokenNames: Set<string>;
  /** The frame the board being cleaned is drawn in, for words pushed off it. */
  box: { w: number; h: number };
  /** File-name words of the design's pictures, so a picture's alt text that is its own file name is dropped. */
  fileWords: Set<string>;
  /** Design state names the chosen boards use, with the number each is sent under (s1, s2 ...). */
  states: Map<string, string>;
  /** Kept elements with their original rules, read after every board is cleaned (a press may name a later element). */
  pending: Array<{ id: string; board: string; el: DesignElement }>;
  /** The new element ids of each new board. A toggle, show or hide only reaches an element of its own board. */
  boardElements: Map<string, Set<string>>;
  currentBoard: string;
}

function cleanAsset(ctx: Context, original: string): string | null {
  const known = ctx.assetIds.get(original);
  if (known) return known;
  const bytes = ctx.readAsset(original);
  if (!bytes || !ASSET_MIME_SET.has(bytes.mime)) return null;
  if (bytes.base64.length > Math.ceil(SNAPSHOT_MAX_BYTES * 0.75)) return null;
  const id = `a${ctx.assetIds.size + 1}`;
  ctx.assetIds.set(original, id);
  ctx.assets.set(id, bytes);
  return id;
}

function cleanStyle(ctx: Context, style: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(style)) {
    if (!CSS_PROPS.has(name) || cssValueProblem(raw, name)) continue;
    let value = raw;
    let keep = true;
    for (const original of assetIdsIn(raw)) {
      const id = cleanAsset(ctx, original);
      if (!id) keep = false;
      else value = value.split(`asset(${original})`).join(`asset(${id})`);
    }
    if (!keep) continue;
    for (const word of value.matchAll(/var\(--([a-z0-9-]+)\)/gi)) ctx.tokenNames.add(word[1]!.toLowerCase());
    out[name] = value;
  }
  return out;
}

/** Pixels from a CSS length such as 12px; anything else is unknown (null). */
function px(value: string | undefined): number | null {
  if (value === undefined) return null;
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Hidden in a way that nothing inside it can undo: display none, opacity 0, a filter or scale that makes it nothing, a clip
 * that cuts it away, or a box placed wholly off the frame outside any scrolling part. Visibility hidden counts only when no
 * part of it sets visibility back to visible. Everything else (a colour, a font, a fill, a clip that a child may escape) is left to
 * the browser check, which draws the board and keeps what a visitor can see.
 */
export function surelyHidden(el: DesignElement, box: { w: number; h: number }, inScroller: boolean): boolean {
  const style = el.style;
  const v = (name: string) => style[name]?.trim().toLowerCase();
  if (v('display') === 'none') return true;
  const opacity = v('opacity');
  if (opacity !== undefined && /^0+(\.0+)?$/.test(opacity)) return true;
  const filter = v('filter');
  if (filter !== undefined && /opacity\(\s*0(\.0+)?%?\s*\)/.test(filter)) return true;
  const transform = v('transform');
  if (transform !== undefined && /^scale(x|y)?\(\s*0(\s*[,)]|\s*$)/.test(transform)) return true;
  if (clipsAway(v('clip-path'))) return true;
  if (v('visibility') === 'hidden' || v('visibility') === 'collapse') return !hasVisibleChild(el);
  if (!inScroller && (v('position') === 'absolute' || v('position') === 'fixed')) {
    const left = px(style.left);
    const width = px(style.width) ?? 0;
    // Off the frame sideways: the frame scrolls down only, so nothing brings it back. (Down is left to the browser check.)
    if (left !== null && (left >= box.w || left + width <= 0)) return true;
  }
  return false;
}

function isScrollerStyle(style: Record<string, string>): boolean {
  const over = [style.overflow, style['overflow-x'], style['overflow-y']].map((x) => x?.trim().toLowerCase());
  return over.some((x) => x === 'auto' || x === 'scroll');
}

function hasVisibleChild(el: DesignElement): boolean {
  for (const child of el.children) {
    if (!('tag' in child)) continue;
    const vis = child.style.visibility?.trim().toLowerCase();
    if (vis === 'visible') return true;
    if (hasVisibleChild(child)) return true;
  }
  return false;
}

/**
 * True when nothing of the element can be seen: hidden by CSS, made transparent or empty, or placed wholly off the frame.
 * Only the cases a style can state plainly are judged; anything else is kept.
 */
export function cssHidden(style: Record<string, string>, box: { w: number; h: number }): boolean {
  const v = (name: string) => style[name]?.trim().toLowerCase();
  if (v('display') === 'none') return true;
  if (v('visibility') === 'hidden' || v('visibility') === 'collapse') return true;
  const opacity = v('opacity');
  if (opacity !== undefined && /^0+(\.0+)?$/.test(opacity)) return true;
  if (v('color') === 'transparent' || isFullyTransparent(v('color'))) return true;
  // Text painted with a fill instead of a colour: transparent fill reads as nothing, as a colour does.
  if (v('-webkit-text-fill-color') === 'transparent' || isFullyTransparent(v('-webkit-text-fill-color'))) return true;
  const size = v('font-size');
  if (size !== undefined && /^0(px)?$/.test(size)) return true;
  // Clipped away completely.
  if (clipsAway(v('clip-path'))) return true;
  // Pushed far off to the left: text-indent beyond the whole frame.
  const indent = px(style['text-indent']);
  if (indent !== null && indent <= -box.w) return true;
  // Collapsed to nothing and cut off (max-height, width or height 0 with overflow hidden or clip).
  const clipped = v('overflow') === 'hidden' || v('overflow') === 'clip';
  if (clipped && (v('max-height') === '0' || v('max-height') === '0px' || v('width') === '0' || v('width') === '0px' || v('height') === '0' || v('height') === '0px')) return true;
  // Scaled to nothing.
  const transform = v('transform');
  if (transform !== undefined && /^scale(x|y)?\(\s*0(\s*[,)]|\s*$)/.test(transform)) return true;
  // A filter that makes the element fully transparent.
  const filter = v('filter');
  if (filter !== undefined && /opacity\(\s*0(\.0+)?%?\s*\)/.test(filter)) return true;
  if (v('position') === 'absolute' || v('position') === 'fixed') {
    const left = px(style.left);
    const top = px(style.top);
    const width = px(style.width) ?? 0;
    const height = px(style.height) ?? 0;
    if (left !== null && (left >= box.w || left + width <= 0)) return true;
    if (top !== null && (top >= box.h || top + height <= 0)) return true;
  }
  return false;
}

/**
 * A clip-path that leaves no area: inset() whose sides take the whole box, or a circle or ellipse of radius zero. A clip
 * path we cannot read is not judged here.
 */
function clipsAway(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (/^(circle|ellipse)\(\s*0(px)?\s*[ ,)]/.test(value)) return true;
  const inset = /^inset\(([^)]*?)(\s+round[^)]*)?\)$/.exec(value);
  if (!inset) return false;
  const sides = inset[1]!.trim().split(/\s+/).map((part) => /^(\d+(?:\.\d+)?)%$/.exec(part)?.[1]).map((n) => (n === undefined ? NaN : Number(n)));
  if (sides.some((n) => Number.isNaN(n))) return false;
  const [top, right = top, bottom = top, left = right] = sides as number[];
  return top! + bottom! >= 100 || left! + right! >= 100;
}

/** A colour in rgb(), rgba(), hsl() or hsla() form whose alpha is zero. */
function isFullyTransparent(value: string | undefined): boolean {
  return value !== undefined && /^(rgba?|hsla?)\([^)]*[,/]\s*0(\.0+)?%?\s*\)$/.test(value);
}

/** A word that is the name of a file (with an extension, or the name an insert gave it) is not a word a visitor should see. */
export function looksLikeFileName(value: string, fileWords: Set<string>): boolean {
  const t = value.trim();
  if (!t) return false;
  if (fileWords.has(t)) return true;
  return /\.[A-Za-z0-9]{2,5}$/.test(t) && !/\s/.test(t);
}

function cleanElement(ctx: Context, el: DesignElement, inScroller = false): DesignElement | null {
  // A hidden element was the person's choice not to show it. It stays out of the copy.
  if (el.hidden) return null;
  // Hidden by its style in a way no picture can bring back (display, visibility, no font). Everything else that cssHidden
  // judges goes to the browser check, which draws it and keeps the text a visitor can see.
  if (surelyHidden(el, ctx.box, inScroller)) return null;
  const id = `e${++ctx.nextElement}`;
  ctx.elements.set(el.id, id);
  ctx.pending.push({ id, board: ctx.currentBoard, el });
  ctx.boardElements.get(ctx.currentBoard)?.add(id);
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(el.attrs ?? {})) {
    if (name === 'href') {
      // Links are set in a second pass, once every element of the chosen boards has its new id.
      attrs.href = value;
    } else if (name === 'src') {
      const m = /^asset:([A-Za-z0-9_-]{1,64})$/.exec(value);
      const assetId = m ? cleanAsset(ctx, m[1]!) : null;
      if (assetId) attrs.src = `asset:${assetId}`;
    } else if (KEPT_ATTRS.has(name) && ATTR_SET.has(name) && !attrProblem(name, value)) {
      // Words a picture was given from its file name are not shown either: alt, title and aria-label are read out.
      if ((name === 'alt' || name === 'title' || name === 'aria-label' || name === 'value') && looksLikeFileName(value, ctx.fileWords)) continue;
      attrs[name] = value;
    }
  }
  const children: DesignNode[] = [];
  for (const child of el.children) {
    if ('tag' in child) {
      const kept = cleanElement(ctx, child, inScroller || isScrollerStyle(el.style));
      if (kept) children.push(kept);
    } else if (typeof child.text === 'string') {
      children.push({ text: child.text.slice(0, TEXT_MAX) });
    }
  }
  return { id, tag: el.tag, style: cleanStyle(ctx, el.style), attrs: Object.keys(attrs).length ? attrs : undefined, children };
}

/** A link goes to a chosen board (or to an element of the same board). Anything else does nothing. */
/**
 * One element's play rules, with every id renumbered. A rule that points at something outside the copy is dropped, so a press
 * to a board that was not chosen does nothing. `open` (a link out of the copy) is not carried at all.
 */
function playFor(entry: { id: string; board: string; el: DesignElement }, ctx: Context): PlayEntry | null {
  const out: PlayEntry = {};
  const when = entry.el.when;
  const state = when ? ctx.states.get(when.state) : undefined;
  if (when && state !== undefined) out.when = { state, is: String(when.is).slice(0, 200) };
  const same = ctx.boardElements.get(entry.board) ?? new Set<string>();
  const actions: PlayAction[] = [];
  for (const action of entry.el.interactions ?? []) {
    const mapped = mapAction(action, ctx, same);
    if (mapped) actions.push(mapped);
  }
  if (actions.length) out.interactions = actions;
  return out.when || out.interactions ? out : null;
}

function mapAction(action: Interaction, ctx: Context, same: Set<string>): PlayAction | null {
  if (action.on !== 'press' && action.on !== 'change') return null;
  if (action.do === 'go') {
    const board = ctx.boards.get(action.board);
    return board && action.on === 'press' ? { on: 'press', do: 'go', board, ...(action.motion ? { motion: action.motion } : {}) } : null;
  }
  if (action.do === 'back') return action.on === 'press' ? { on: 'press', do: 'back' } : null;
  if (action.do === 'toggle' || action.do === 'show' || action.do === 'hide') {
    const element = ctx.elements.get(action.element);
    return action.on === 'press' && element && same.has(element) ? { on: 'press', do: action.do, element } : null;
  }
  if (action.do === 'set') {
    const state = ctx.states.get(action.state);
    return state === undefined ? null : { on: action.on, do: 'set', state, value: String(action.value).slice(0, 200) };
  }
  return null;
}

function rewriteLinks(el: DesignElement, ctx: Context): void {
  if (el.attrs?.href !== undefined) {
    const target = el.attrs.href.startsWith('#') ? el.attrs.href.slice(1) : '';
    if (target && ctx.boards.has(target)) el.attrs.href = `#${ctx.boards.get(target)}`;
    else if (target && ctx.elements.has(target)) el.attrs.href = `#${ctx.elements.get(target)}`;
    else el.attrs.href = '#';
  }
  for (const child of el.children) if ('tag' in child) rewriteLinks(child, ctx);
}

function tokenCss(design: Design, ctx: Context): string {
  const lines: string[] = [];
  for (const token of design.tokens) {
    if (!ctx.tokenNames.has(token.name.toLowerCase())) continue;
    if (!/^[a-z0-9-]{1,60}$/i.test(token.name) || cssValueProblem(token.value)) continue;
    lines.push(`--${token.name}:${token.value};`);
  }
  for (const [id, asset] of ctx.assets) {
    if (asset.mime.startsWith('image/') || asset.mime === 'video/mp4') lines.push(`--asset-${id}:url("data:${asset.mime};base64,${asset.base64}");`);
  }
  return lines.length ? `:root{${lines.join('')}}` : '';
}

function fontCss(ctx: Context): string {
  const rules: string[] = [];
  for (const asset of ctx.assets.values()) {
    if (asset.mime !== 'font/woff2' || !asset.family || !FAMILY_OK.test(asset.family)) continue;
    const weight = asset.weight && /^[0-9a-z ]{1,12}$/i.test(asset.weight) ? asset.weight : 'normal';
    const style = asset.style === 'italic' ? 'italic' : 'normal';
    rules.push(`@font-face{font-family:"${asset.family}";src:url("data:font/woff2;base64,${asset.base64}") format("woff2");font-weight:${weight};font-style:${style};}`);
  }
  return rules.join('');
}

/** The base of a picture's name, as the picture insert gives it to alt text: no folder, no extension, separators as spaces. */
function fileWord(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  return base.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Notes the design states a board uses, through its `when` and its set presses. Only those states leave the Mac. */
function collectStates(el: DesignElement, design: Design, ctx: Context): void {
  const note = (name: string | undefined) => {
    if (!name || !(name in design.states) || ctx.states.has(name)) return;
    ctx.states.set(name, `s${ctx.states.size + 1}`);
  };
  note(el.when?.state);
  for (const action of el.interactions ?? []) if (action.do === 'set') note(action.state);
  for (const child of el.children) if ('tag' in child) collectStates(child, design, ctx);
}

/**
 * Builds the shared copy of the chosen boards, in the order chosen. Ids the design does not hold are ignored. Throws
 * ShareTooLarge past 100 MB. The caller reads pictures and fonts; this function decides which ones may travel.
 */
export function buildSnapshot(design: Design, chosen: string[], readAsset: AssetReader, now = Date.now(), bundledCss = ''): ShareSnapshot {
  const boards: Board[] = [];
  for (const id of chosen) {
    const board = design.boards.find((candidate) => candidate.id === id);
    if (board && !boards.includes(board)) boards.push(board);
  }
  const ctx: Context = {
    nextElement: 0,
    elements: new Map(),
    boards: new Map(boards.map((board, index) => [board.id, `b${index + 1}`])),
    assetIds: new Map(),
    assets: new Map(),
    readAsset,
    tokenNames: new Set(),
    box: { w: 0, h: 0 },
    fileWords: new Set(Object.values(design.assets).map((a) => fileWord(a.name))),
    states: new Map(),
    pending: [],
    boardElements: new Map(),
    currentBoard: '',
  };

  const kept: Array<{ board: Board; root: DesignElement }> = [];
  for (const board of boards) {
    ctx.box = { w: board.w, h: board.h };
    ctx.currentBoard = ctx.boards.get(board.id)!;
    ctx.boardElements.set(ctx.currentBoard, new Set());
    collectStates(board.root, design, ctx);
    const root = cleanElement(ctx, board.root);
    if (root) kept.push({ board, root });
  }
  for (const { root } of kept) rewriteLinks(root, ctx);

  const shared: ShareBoard[] = kept.map(({ board, root }) => ({
    id: ctx.boards.get(board.id)!,
    name: board.name.slice(0, 200),
    kind: board.kind,
    w: board.w,
    h: board.h,
    html: writeHtml(root, { asset: (id) => (ctx.assets.has(id) ? `data:${ctx.assets.get(id)!.mime};base64,${ctx.assets.get(id)!.base64}` : undefined) }),
    play: {},
  }));
  for (const entry of ctx.pending) {
    const play = playFor(entry, ctx);
    if (!play) continue;
    const owner = shared.find((board) => board.id === entry.board);
    if (owner) owner.play[entry.id] = play;
  }

  const snapshot: ShareSnapshot = {
    format: 1,
    title: design.title.slice(0, 200),
    revision: design.revision,
    createdAt: now,
    css: `${tokenCss(design, ctx)}${fontCss(ctx)}${bundledCss}`,
    boards: shared,
    states: [...ctx.states].slice(0, 200).map(([original, id]) => ({ id, start: String(design.states[original] ?? '').slice(0, 200) })),
  };
  if (JSON.stringify(snapshot).length > SNAPSHOT_MAX_BYTES) throw new ShareTooLarge();
  return snapshot;
}
