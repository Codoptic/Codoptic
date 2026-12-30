/**
 * Find and replace across every board: the words in text-only elements, colour and font values in element styles, and the
 * colour and font tokens. Matches are listed first; a change is made only from the ones chosen, as one set of operations (one
 * History step). Locked elements are listed and skipped, because a change to them is refused. Pure.
 */
import { layerName } from './layers';
import type { Board, Design, DesignElement, DesignOp, Token } from '@/lib/codesign/types';

export type FindKind = 'text' | 'colour' | 'font';

export interface FindOptions {
  kind: FindKind;
  query: string;
  replacement: string;
  matchCase: boolean;
}

export interface Match {
  /** A stable key for selecting the match. */
  key: string;
  board: string;
  boardName: string;
  /** The element, when the match is in one. */
  element?: string;
  /** The token, when the match is a token's value. */
  token?: string;
  /** The style property, for a colour or font in an element style. */
  prop?: string;
  label: string;
  before: string;
  after: string;
  locked: boolean;
}

const COLOUR_PROP = /colou?r|background|border|fill|stroke|shadow|outline/;
const FONT_PROP = /^font-family$/;

function pattern(query: string, matchCase: boolean): RegExp | null {
  if (!query) return null;
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
}

/**
 * The words round the first match, for a list row: the found word in its own case, with up to `radius` characters either
 * side, moved out to whole words so nothing is cut mid-word. Null when the words are not there.
 */
export function excerpt(text: string, query: string, matchCase: boolean, radius = 24): { pre: string; hit: string; post: string } | null {
  const re = pattern(query, matchCase);
  const m = re ? re.exec(text) : null;
  if (!m) return null;
  const start = m.index;
  const end = start + m[0].length;
  let from = Math.max(0, start - radius);
  if (from > 0) {
    const space = text.lastIndexOf(' ', from);
    from = space === -1 ? 0 : space + 1;
  }
  let to = Math.min(text.length, end + radius);
  if (to < text.length) {
    const space = text.indexOf(' ', to);
    to = space === -1 ? text.length : space;
  }
  return {
    pre: (from > 0 ? '…' : '') + text.slice(from, start),
    hit: text.slice(start, end),
    post: text.slice(end, to) + (to < text.length ? '…' : ''),
  };
}

function walk(el: DesignElement, visit: (el: DesignElement) => void) {
  visit(el);
  for (const child of el.children) if ('tag' in child) walk(child, visit);
}

/** An element whose children are only words, so its text can be set as a whole without losing anything. */
function textOnly(el: DesignElement): string | null {
  if (!el.children.length || !el.children.every((c) => !('tag' in c))) return null;
  return el.children.map((c) => ('text' in c ? c.text : '')).join('');
}

export function findMatches(design: Design, opts: FindOptions): Match[] {
  const re = pattern(opts.query, opts.matchCase);
  if (!re) return [];
  const out: Match[] = [];
  const swap = (s: string) => s.replace(re, opts.replacement);
  for (const board of design.boards as Board[]) {
    walk(board.root, (el) => {
      if (el.id === board.root.id) return;
      const label = layerName(el);
      if (opts.kind === 'text') {
        const text = textOnly(el);
        if (text === null) return;
        re.lastIndex = 0;
        if (!re.test(text)) return;
        re.lastIndex = 0;
        out.push({ key: `t:${board.id}:${el.id}`, board: board.id, boardName: board.name, element: el.id, label, before: text, after: swap(text), locked: Boolean(el.locked) });
        return;
      }
      for (const [prop, value] of Object.entries(el.style)) {
        const wanted = opts.kind === 'colour' ? COLOUR_PROP.test(prop) : FONT_PROP.test(prop);
        if (!wanted) continue;
        re.lastIndex = 0;
        if (!re.test(value)) continue;
        re.lastIndex = 0;
        out.push({ key: `s:${board.id}:${el.id}:${prop}`, board: board.id, boardName: board.name, element: el.id, prop, label, before: value, after: swap(value), locked: Boolean(el.locked) });
      }
    });
  }
  if (opts.kind !== 'text') {
    for (const token of design.tokens) {
      if ((opts.kind === 'colour' && token.kind !== 'colour') || (opts.kind === 'font' && token.kind !== 'font')) continue;
      re.lastIndex = 0;
      if (!re.test(token.value)) continue;
      re.lastIndex = 0;
      out.push({ key: `k:${token.name}`, board: '', boardName: 'All boards', token: token.name, label: token.label || token.name, before: token.value, after: swap(token.value), locked: false });
    }
  }
  return out;
}

/** One set of operations for the chosen matches. Locked matches are left out. */
export function replaceOps(design: Design, chosen: Match[]): { ops: DesignOp[]; skipped: number; count: number } {
  const ops: DesignOp[] = [];
  const styles = new Map<string, { board: string; id: string; set: Record<string, string> }>();
  let skipped = 0;
  let count = 0;
  for (const m of chosen) {
    if (m.locked) { skipped += 1; continue; }
    count += 1;
    if (m.token !== undefined) {
      const token = design.tokens.find((t) => t.name === m.token) as Token | undefined;
      if (token) ops.push({ op: 'token.put', token: { ...token, value: m.after } });
      continue;
    }
    if (m.prop === undefined) {
      ops.push({ op: 'text', board: m.board, id: m.element!, text: m.after });
      continue;
    }
    const key = `${m.board}:${m.element}`;
    const entry = styles.get(key) ?? { board: m.board, id: m.element!, set: {} };
    entry.set[m.prop] = m.after;
    styles.set(key, entry);
  }
  for (const entry of styles.values()) ops.push({ op: 'style', board: entry.board, id: entry.id, set: entry.set });
  return { ops, skipped, count };
}
