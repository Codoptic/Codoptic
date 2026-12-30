/**
 * The full document for a board's sandboxed frame: the board's HTML, its tokens as CSS properties, a strict Content-Security-
 * Policy with no network at all, and the one bridge script allowed by its hash.
 *
 * The host runs the frame with `sandbox="allow-scripts"` (no same-origin) and gives it one MessagePort: it posts
 * { v: 1, type: "init" } to the frame with port2 transferred, and keeps port1. Every message is checked by checkFrameMessage
 * (what the frame may send) or checkHostMessage (what the host may send) before it is used. The bridge checks the same rules.
 * Words and sizes from the frame are data: the host never runs them as code or writes them as HTML.
 */
import { createHash } from 'node:crypto';
import { cssValueProblem, ID_RE } from './allow';
import { BRIDGE_SOURCE } from './bridge';
import { writeHtml } from './html';
import type { Design, DesignElement, Interaction } from './types';

export const BRIDGE_HASH = `sha256-${createHash('sha256').update(BRIDGE_SOURCE, 'utf8').digest('base64')}`;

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

const TOKEN_NAME_RE = /^[a-z][a-z0-9-]{0,60}$/;

export interface PreviewOptions {
  /** Asset id to the blob or data address the host made for it. Anything else is left out. */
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

function collectPlay(el: DesignElement, into: Record<string, PlayEntry>): void {
  if (el.when || (el.interactions && el.interactions.length)) {
    into[el.id] = { ...(el.when ? { when: el.when } : {}), ...(el.interactions?.length ? { interactions: el.interactions } : {}) };
  }
  for (const child of el.children) if ('tag' in child) collectPlay(child, into);
}

export function previewDocument(design: Design, boardId: string, options: PreviewOptions = {}): string {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  const tokens = design.tokens
    .filter((t) => TOKEN_NAME_RE.test(t.name) && cssValueProblem(t.value) === null)
    .map((t) => `--${t.name}: ${t.value};`)
    .join(' ');
  const assets: Record<string, string> = {};
  for (const [id, url] of Object.entries(options.assets ?? {})) {
    if (ID_RE.test(id) && /^(blob:|data:image\/)/.test(url) && url.length <= 2_000_000) assets[id] = url;
  }
  const html = writeHtml(board.root, { asset: (id) => assets[id] });
  const play: Record<string, PlayEntry> = {};
  collectPlay(board.root, play);
  const data = { board: board.id, revision: design.revision, states: design.states, elements: play };
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<style>:root { ${tokens} } html, body { margin: 0; }</style>`,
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
  sw: number;
  sh: number;
}

export type FrameMessage =
  | { v: 1; type: 'ready' }
  | { v: 1; type: 'under'; seq: number; id: string | null }
  | { v: 1; type: 'press'; id: string; do: 'go' | 'back' | 'set' | 'open'; board?: string; state?: string; value?: string; href?: string }
  | { v: 1; type: 'boxes'; board: string; revision: number; boxes: Record<string, BoxReport> };

export type HostMessage =
  | { v: 1; type: 'init' }
  | { v: 1; type: 'set'; id: string; style?: Record<string, string>; text?: string }
  | { v: 1; type: 'point'; seq: number; x: number; y: number }
  | { v: 1; type: 'state'; name: string; value: string }
  | { v: 1; type: 'play'; on: boolean };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOk = (s: unknown): s is string => typeof s === 'string' && ID_RE.test(s);
const strOk = (s: unknown, n: number): s is string => typeof s === 'string' && s.length <= n;
const numOk = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const only = (m: Record<string, unknown>, keys: string[]) => Object.keys(m).every((k) => keys.includes(k));

/** Checks what the frame sent. Returns the message typed, or null for anything the host must not act on. */
export function checkFrameMessage(data: unknown): FrameMessage | null {
  if (!isObj(data) || data.v !== 1) return null;
  const m = data;
  switch (m.type) {
    case 'ready':
      return only(m, ['v', 'type']) ? { v: 1, type: 'ready' } : null;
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
      for (const [id, b] of entries) {
        if (!idOk(id) || !isObj(b)) return null;
        if (!(numOk(b.x, -1e5, 1e5) && numOk(b.y, -1e5, 1e5) && numOk(b.w, 0, 1e5) && numOk(b.h, 0, 1e5) && numOk(b.sw, 0, 1e5) && numOk(b.sh, 0, 1e5))) return null;
      }
      return m as unknown as FrameMessage;
    }
    default:
      return null;
  }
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
      if (m.style !== undefined) {
        if (!isObj(m.style)) return null;
        const keys = Object.keys(m.style);
        if (keys.length > 50) return null;
        for (const k of keys) {
          const v = m.style[k];
          if (!/^[a-z][a-z-]{0,60}$/.test(k) || !strOk(v, 500) || /url\s*\(|expression\s*\(|[<>{}\\;]/i.test(v)) return null;
        }
      }
      return m as unknown as HostMessage;
    }
    case 'point':
      return only(m, ['v', 'type', 'seq', 'x', 'y']) && numOk(m.seq, 0, 1e9) && numOk(m.x, -1e5, 1e5) && numOk(m.y, -1e5, 1e5) ? (m as unknown as HostMessage) : null;
    case 'state':
      return only(m, ['v', 'type', 'name', 'value']) && idOk(m.name) && strOk(m.value, 200) ? (m as unknown as HostMessage) : null;
    case 'play':
      return only(m, ['v', 'type', 'on']) && typeof m.on === 'boolean' ? (m as unknown as HostMessage) : null;
    default:
      return null;
  }
}
