/**
 * The full document for a board's sandboxed frame: the board's HTML, its tokens as CSS properties, a strict Content-Security-
 * Policy with no network at all, and the one bridge script allowed by its hash.
 *
 * The frame has no shared origin, so the host sends picture and font bytes over the port (an `asset` message). The bridge
 * makes its own blob addresses. A picture not yet sent shows a quiet placeholder. Exports can instead give data addresses.
 *
 * The host runs the frame with `sandbox="allow-scripts"` (no same-origin) and gives it one MessagePort: it posts
 * { v: 1, type: "init" } to the frame with port2 transferred, and keeps port1. Every message is checked by checkFrameMessage
 * (what the frame may send) or checkHostMessage (what the host may send) before it is used. The bridge checks the same rules.
 * Words and sizes from the frame are data: the host never runs them as code or writes them as HTML.
 */
import { ASSET_MIME_SET, assetIdsIn, CSS_NAME_RE, CSS_PROPS, cssValueProblem, ID_RE, MAX_ASSET_BYTES } from './allow';
import { BRIDGE_SOURCE } from './bridge';
import { bundledFacesFor, faceCss } from './fonts';
import { writeHtml } from './html';
import type { Design, DesignElement, Interaction } from './types';

/** The hash of BRIDGE_SOURCE, written out because this module also runs in the browser. A test works it out again: change both together. */
export const BRIDGE_HASH = 'sha256-usmT7kuUV6F244qAJ9n8AIoNkVJWATOLFg2Q1Rh9In0=';

/** No network at all: no connections, frames, objects or outside pictures. Pictures and fonts come only as blob or data addresses. */
export const PREVIEW_CSP = [
  "default-src 'none'",
  'img-src blob: data:',
  'font-src blob: data:',
  'media-src blob: data:',
  "style-src 'unsafe-inline'",
  `script-src '${BRIDGE_HASH}'`,
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Shown for a picture whose bytes have not arrived: a quiet grey, never a broken picture. */
export const PLACEHOLDER_PAINT = 'linear-gradient(#eef0f4, #eef0f4)';

const TOKEN_NAME_RE = /^[a-z][a-z0-9-]{0,60}$/;
const FAMILY_RE = /^[A-Za-z0-9 _-]{1,60}$/;
const WEIGHT_RE = /^(normal|bold|[1-9]\d{0,3}( [1-9]\d{0,3})?)$/;
const STYLE_RE = /^(normal|italic|oblique)$/;
/** An export's data address, whole: only base64 after the type, so it can never close the style it is written into. */
const DATA_PICTURE_RE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const DATA_FONT_RE = /^data:font\/woff2;base64,[A-Za-z0-9+/]+={0,2}$/;
/** Base64 is a third longer than the bytes it holds. */
const MAX_DATA_ADDRESS = Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 100;

export interface PreviewOptions {
  /** Export only: asset id to a data address. The live preview leaves this out and receives bytes over the port. */
  assets?: Record<string, string>;
}

/** Makes JSON safe inside a script element: nothing in it can close the element. */
function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

type PlayEntry = { when?: DesignElement['when']; interactions?: Interaction[] };

function walk(el: DesignElement, visit: (el: DesignElement) => void): void {
  visit(el);
  for (const child of el.children) if ('tag' in child) walk(child, visit);
}

/** The asset ids the board uses, in its styles or as a picture. */
export function assetIdsOf(root: DesignElement): Set<string> {
  const ids = new Set<string>();
  walk(root, (el) => {
    for (const value of Object.values(el.style)) for (const id of assetIdsIn(value)) ids.add(id);
    const src = el.attrs?.src;
    if (typeof src === 'string') {
      const m = /^asset:([A-Za-z0-9_-]{1,64})$/.exec(src);
      if (m) ids.add(m[1]!);
    }
  });
  return ids;
}

export function previewDocument(design: Design, boardId: string, options: PreviewOptions = {}): string {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  const tokens = design.tokens
    .filter((t) => TOKEN_NAME_RE.test(t.name) && cssValueProblem(t.value) === null)
    .map((t) => `--${t.name}: ${t.value};`)
    .join(' ');

  // Export data addresses only. Anything else (such as an editor's blob address, which this frame cannot load) is left out.
  const exported: Record<string, string> = {};
  for (const [id, url] of Object.entries(options.assets ?? {})) {
    if (ID_RE.test(id) && url.length <= MAX_DATA_ADDRESS && (DATA_PICTURE_RE.test(url) || DATA_FONT_RE.test(url))) exported[id] = url;
  }
  const asset = (id: string) => exported[id];

  // One variable per picture: the bridge replaces it with the picture's blob address when the bytes arrive.
  const vars = [...assetIdsOf(board.root)].sort().map((id) => {
    const url = design.assets[id]?.mime === 'font/woff2' ? undefined : asset(id);
    return `--asset-${id}: ${url ? `url("${url}")` : PLACEHOLDER_PAINT};`;
  });
  const html = writeHtml(board.root, { asset });

  const play: Record<string, PlayEntry> = {};
  walk(board.root, (el) => {
    if (el.when || (el.interactions && el.interactions.length)) {
      play[el.id] = { ...(el.when ? { when: el.when } : {}), ...(el.interactions?.length ? { interactions: el.interactions } : {}) };
    }
  });
  const fonts: Record<string, { family: string; weight?: string; style?: string }> = {};
  for (const [id, entry] of Object.entries(design.assets)) {
    if (entry.mime !== 'font/woff2' || !ID_RE.test(id)) continue;
    const family = entry.family ?? entry.name.replace(/\.[A-Za-z0-9]+$/, '');
    if (FAMILY_RE.test(family)) fonts[id] = { family, ...(entry.weight ? { weight: entry.weight } : {}), ...(entry.style ? { style: entry.style } : {}) };
  }

  // An export has no host to send its fonts, so they are written into the page.
  const uploaded = Object.entries(fonts).flatMap(([id, font]) => {
    const url = exported[id];
    if (!url || !DATA_FONT_RE.test(url)) return [];
    const weight = font.weight && WEIGHT_RE.test(font.weight) ? font.weight : 'normal';
    const style = font.style && STYLE_RE.test(font.style) ? font.style : 'normal';
    return [`@font-face { font-family: "${font.family}"; src: url("${url}") format("woff2"); font-weight: ${weight}; font-style: ${style}; }`];
  });

  // The bundled faces the design uses, when their bytes came as data addresses (the editor and the exports give them so).
  const bundled = bundledFacesFor(design).flatMap((face) => {
    const url = exported[face.id];
    return url && DATA_FONT_RE.test(url) ? [faceCss(face, url)] : [];
  });
  const faces = [...bundled, ...uploaded];

  const data = { board: board.id, revision: design.revision, states: design.states, elements: play, fonts };
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<style>${faces.length ? `${faces.join(' ')} ` : ''}:root { ${[tokens, ...vars].join(' ')} } html, body { margin: 0; background: var(--colour-paper, #ffffff); } [hidden] { display: none !important; } img[data-asset]:not([src]) { background: #eef0f4; }</style>`,
    '</head><body>',
    `<main data-board="${board.id}">${html}</main>`,
    `<script type="application/json" id="cdx-play">${safeJson(data)}</script>`,
    `<script>${BRIDGE_SOURCE}</script>`,
    '</body></html>',
  ].join('\n');
}

// ---- messages --------------------------------------------------------------------------------------------------------

export interface BoxReport {
  x: number;
  y: number;
  w: number;
  h: number;
  scrollW: number;
  scrollH: number;
  /** Rendered lines of the element's own words, when it has words. */
  lines?: number;
  /** The font family really in use (the first in the stack that has loaded, else the first). */
  font?: string;
  /** Font size in pixels. */
  size?: number;
  /** The words' colour, as the browser computes it. */
  colour?: string;
  /** The colour behind the words. Unset when the background is a picture or a gradient. */
  behind?: string;
}

export type FrameMessage =
  | { v: 1; type: 'ready' }
  | { v: 1; type: 'under'; seq: number; id: string | null }
  /** The character offset in an element's words under a point, or null when the point is not on its words. */
  | { v: 1; type: 'at'; seq: number; offset: number | null }
  | { v: 1; type: 'press'; id: string; do: 'go' | 'back' | 'set' | 'open'; board?: string; state?: string; value?: string; href?: string }
  | { v: 1; type: 'boxes'; board: string; revision: number; boxes: Record<string, BoxReport> };

export type HostMessage =
  | { v: 1; type: 'init' }
  | { v: 1; type: 'set'; id: string; style?: Record<string, string>; text?: string }
  | { v: 1; type: 'point'; seq: number; x: number; y: number }
  | { v: 1; type: 'caret'; seq: number; id: string; x: number; y: number }
  | { v: 1; type: 'state'; name: string; value: string }
  | { v: 1; type: 'play'; on: boolean }
  | { v: 1; type: 'asset'; id: string; mime: string; bytes: ArrayBuffer };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOk = (s: unknown): s is string => typeof s === 'string' && ID_RE.test(s);
const strOk = (s: unknown, n: number): s is string => typeof s === 'string' && s.length <= n;
const numOk = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const only = (m: Record<string, unknown>, keys: string[]) => Object.keys(m).every((k) => keys.includes(k));
const optional = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);

function boxOk(b: unknown): boolean {
  if (!isObj(b)) return false;
  if (!(numOk(b.x, -1e5, 1e5) && numOk(b.y, -1e5, 1e5) && numOk(b.w, 0, 1e5) && numOk(b.h, 0, 1e5) && numOk(b.scrollW, 0, 1e5) && numOk(b.scrollH, 0, 1e5))) return false;
  return optional(b.lines, (x) => numOk(x, 0, 1e5)) && optional(b.font, (x) => strOk(x, 200)) && optional(b.size, (x) => numOk(x, 0, 1e4)) &&
    optional(b.colour, (x) => strOk(x, 100)) && optional(b.behind, (x) => strOk(x, 100));
}

/** Checks what the frame sent. Returns the message typed, or null for anything the host must not act on. */
export function checkFrameMessage(data: unknown): FrameMessage | null {
  if (!isObj(data) || data.v !== 1) return null;
  const m = data;
  switch (m.type) {
    case 'ready':
      return only(m, ['v', 'type']) ? { v: 1, type: 'ready' } : null;
    case 'at':
      if (!only(m, ['v', 'type', 'seq', 'offset']) || !numOk(m.seq, 0, 1e9)) return null;
      if (!(m.offset === null || (numOk(m.offset, 0, 1e6) && Number.isInteger(m.offset)))) return null;
      return { v: 1, type: 'at', seq: m.seq, offset: m.offset as number | null };
    case 'under':
      if (!only(m, ['v', 'type', 'seq', 'id']) || !numOk(m.seq, 0, 1e9) || !(m.id === null || idOk(m.id))) return null;
      return { v: 1, type: 'under', seq: m.seq, id: m.id ?? null };
    case 'press': {
      if (!only(m, ['v', 'type', 'id', 'do', 'board', 'state', 'value', 'href']) || !idOk(m.id)) return null;
      if (!['go', 'back', 'set', 'open'].includes(m.do as string)) return null;
      if (m.board !== undefined && !idOk(m.board)) return null;
      if (m.state !== undefined && !idOk(m.state)) return null;
      if (m.value !== undefined && !strOk(m.value, 200)) return null;
      if (m.href !== undefined && !strOk(m.href, 200)) return null;
      return m as unknown as FrameMessage;
    }
    case 'boxes': {
      if (!only(m, ['v', 'type', 'board', 'revision', 'boxes']) || !idOk(m.board) || !numOk(m.revision, 0, 1e12)) return null;
      if (!isObj(m.boxes)) return null;
      const entries = Object.entries(m.boxes);
      if (entries.length > 5000) return null;
      for (const [id, b] of entries) if (!idOk(id) || !boxOk(b)) return null;
      return m as unknown as FrameMessage;
    }
    default:
      return null;
  }
}

/** Checks a style the host sends: a known property, and a value the design itself would accept. */
function styleOk(style: unknown): boolean {
  if (!isObj(style)) return false;
  const keys = Object.keys(style);
  return keys.length <= 50 && keys.every((k) => CSS_NAME_RE.test(k) && CSS_PROPS.has(k) && typeof style[k] === 'string' && cssValueProblem(style[k] as string, k) === null);
}

/** Checks what the host sends. The bridge runs the same rules before it acts. */
export function checkHostMessage(data: unknown): HostMessage | null {
  if (!isObj(data) || data.v !== 1) return null;
  const m = data;
  switch (m.type) {
    case 'init':
      return only(m, ['v', 'type']) ? (m as unknown as HostMessage) : null;
    case 'set': {
      if (!only(m, ['v', 'type', 'id', 'style', 'text']) || !idOk(m.id)) return null;
      if (m.text !== undefined && !strOk(m.text, 20000)) return null;
      if (m.style !== undefined && !styleOk(m.style)) return null;
      return m as unknown as HostMessage;
    }
    case 'caret':
      return only(m, ['v', 'type', 'seq', 'id', 'x', 'y']) && numOk(m.seq, 0, 1e9) && idOk(m.id) && numOk(m.x, -1e5, 1e5) && numOk(m.y, -1e5, 1e5) ? (m as unknown as HostMessage) : null;
    case 'point':
      return only(m, ['v', 'type', 'seq', 'x', 'y']) && numOk(m.seq, 0, 1e9) && numOk(m.x, -1e5, 1e5) && numOk(m.y, -1e5, 1e5) ? (m as unknown as HostMessage) : null;
    case 'state':
      return only(m, ['v', 'type', 'name', 'value']) && idOk(m.name) && strOk(m.value, 200) ? (m as unknown as HostMessage) : null;
    case 'play':
      return only(m, ['v', 'type', 'on']) && typeof m.on === 'boolean' ? (m as unknown as HostMessage) : null;
    case 'asset':
      return only(m, ['v', 'type', 'id', 'mime', 'bytes']) && idOk(m.id) && typeof m.mime === 'string' && ASSET_MIME_SET.has(m.mime) &&
        m.bytes instanceof ArrayBuffer && m.bytes.byteLength <= MAX_ASSET_BYTES
        ? (m as unknown as HostMessage)
        : null;
    default:
      return null;
  }
}
