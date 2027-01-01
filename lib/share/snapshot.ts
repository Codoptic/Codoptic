/**
 * The finished copy a shared link shows. Built from the allow-list, never from the design itself: only the chosen boards, with
 * their names, sizes, looks, pictures and fonts they use, and the links between chosen boards. Everything else stays on the
 * Mac: speaker notes, comments, history, other boards, file names, picture metadata, layer names, guides and fill records.
 * Elements, boards and pictures are renumbered (e1, b1, a1), so no id of the design is in the copy. Pure: no Node imports.
 */
import { writeHtml } from '@/lib/codesign/html';
import { ASSET_MIME_SET, ATTR_SET, CSS_PROPS, assetIdsIn, attrProblem, cssValueProblem } from '@/lib/codesign/allow';
import type { Board, BoardKind, Design, DesignElement, DesignNode } from '@/lib/codesign/types';

/** The most a snapshot may hold, as JSON with its pictures inside. */
export const SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024;
const TEXT_MAX = 20_000;
const FAMILY_OK = /^[A-Za-z0-9 _-]{1,60}$/;
/** Attributes a shared copy keeps. Links and pictures are handled on their own; none of these carries a person's words except the text a control shows. */
const KEPT_ATTRS = new Set(['type', 'value', 'placeholder', 'alt', 'title', 'for', 'd', 'viewBox', 'points', 'role', 'aria-label', 'aria-hidden', 'colspan', 'rowspan', 'scope', 'checked', 'selected', 'disabled', 'readonly', 'rows', 'cols']);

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
}

export interface ShareSnapshot {
  format: 1;
  title: string;
  /** The design's revision when this copy was made. The panel compares it with the design to say the link is older. */
  revision: number;
  createdAt: number;
  /** Tokens and fonts the chosen boards use, and the pictures as custom properties. One stylesheet. */
  css: string;
  boards: ShareBoard[];
  /** The design's named states, as names and starting values. Playing states is not in this version. */
  states: Array<{ name: string; value: string }>;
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

function cleanElement(ctx: Context, el: DesignElement): DesignElement | null {
  // A hidden element was the person's choice not to show it. It stays out of the copy.
  if (el.hidden) return null;
  const id = `e${++ctx.nextElement}`;
  ctx.elements.set(el.id, id);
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
      attrs[name] = value;
    }
  }
  const children: DesignNode[] = [];
  for (const child of el.children) {
    if ('tag' in child) {
      const kept = cleanElement(ctx, child);
      if (kept) children.push(kept);
    } else if (typeof child.text === 'string') {
      children.push({ text: child.text.slice(0, TEXT_MAX) });
    }
  }
  return { id, tag: el.tag, style: cleanStyle(ctx, el.style), attrs: Object.keys(attrs).length ? attrs : undefined, children };
}

/** A link goes to a chosen board (or to an element of the same board). Anything else does nothing. */
function rewriteLinks(el: DesignElement, ctx: Context): void {
  if (el.attrs?.href !== undefined) {
    const target = el.attrs.href.startsWith('#') ? el.attrs.href.slice(1) : '';
    if (target && ctx.boards.has(target)) el.attrs.href = `#board=${ctx.boards.get(target)}`;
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

/**
 * Builds the shared copy of the chosen boards, in the order chosen. Ids the design does not hold are ignored. Throws
 * ShareTooLarge past 100 MB. The caller reads pictures and fonts; this function decides which ones may travel.
 */
export function buildSnapshot(design: Design, chosen: string[], readAsset: AssetReader, now = Date.now()): ShareSnapshot {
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
  };

  const kept: Array<{ board: Board; root: DesignElement }> = [];
  for (const board of boards) {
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
  }));

  const snapshot: ShareSnapshot = {
    format: 1,
    title: design.title.slice(0, 200),
    revision: design.revision,
    createdAt: now,
    css: `${tokenCss(design, ctx)}${fontCss(ctx)}`,
    boards: shared,
    states: Object.entries(design.states)
      .slice(0, 200)
      .map(([name, value]) => ({ name: name.slice(0, 60), value: String(value).slice(0, 200) })),
  };
  if (JSON.stringify(snapshot).length > SNAPSHOT_MAX_BYTES) throw new ShareTooLarge();
  return snapshot;
}
