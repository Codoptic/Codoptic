/**
 * Reads the HTML a model writes into design elements, and writes elements back as clean HTML. Our own small parser: no
 * packages, no browser APIs, so it runs anywhere.
 *
 * Reading is strict about what it keeps and forgiving about how it is written: only allow-listed tags, attributes and CSS
 * properties survive; scripts, frames, event attributes, `javascript:` and outside addresses are dropped and reported; open
 * tags are closed; a `<style>` block of simple class rules is folded into each element's inline style.
 *
 * Ids: a `data-cid` in the input keeps that element's id. Without one, a rewrite keeps the id of the element it matches in the
 * previous tree (same id, then same tag, words and position, then same tag and position). Other design-only fields (name,
 * locked, hidden, interactions, when, slot, component) are not in HTML; they are carried over from the matched element in the
 * previous tree, so a rewrite of a board keeps what a person set on it.
 */
import { ATTR_NAME_RE, ATTR_SET, attrProblem, CANONICAL_TAG, CSS_NAME_RE, CSS_PROPS, cssValueProblem, ID_RE, TAG_SET } from './allow';
import { LIMITS } from './ops';
import type { DesignElement, DesignNode } from './types';

export interface Dropped {
  /** What was dropped, such as "<script>" or "onclick". */
  what: string;
  /** One plain sentence saying why. */
  reason: string;
}

export interface ReadOptions {
  /** The element tree this HTML replaces, used to keep ids and design-only fields. */
  previous?: DesignElement;
  /** Prefix for fresh ids. Defaults to a random one. Tests pass a fixed one. */
  idPrefix?: string;
}

export interface ReadResult {
  root: DesignElement;
  dropped: Dropped[];
}

export class HtmlError extends Error {}

/** Largest HTML the reader takes. A board is far smaller; this only stops a runaway input. */
export const MAX_HTML_CHARS = 2_000_000;

/** Tags with no children in HTML. Their open tag is the whole element. */
const VOID = new Set(['br', 'img', 'input', 'hr', 'wbr', 'col']);
/** Tags whose content is never shown or run: dropped with everything inside. */
const DROP_WITH_CONTENT = new Set(['title', 'script', 'iframe', 'frameset', 'object', 'embed', 'applet', 'noscript', 'template', 'foreignobject', 'use', 'frame', 'meta', 'link', 'base', 'param', 'source', 'track']);
/** Tags that only wrap a document; their content is kept with no report. */
const SILENT_WRAP = new Set(['html', 'body', 'head', '!doctype']);
/** Dropped tags that have no content of their own, so only the tag itself goes. */
const VOID_LIKE = new Set(['meta', 'link', 'base', 'param', 'source', 'track', 'frame', 'embed']);
const DESIGN_FIELDS = ['name', 'locked', 'hidden', 'interactions', 'when', 'slot', 'component'] as const;
/** Lower-case attribute name to its canonical spelling, such as viewbox to viewBox. */
const ATTR_CANON = new Map([...ATTR_SET].map((a) => [a.toLowerCase(), a]));

const ENTITY_RE = /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]{1,9});/gi;
/** Named entities a model writes. Decoded once, when the text is read, never again. */
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  rarr: '\u2192', larr: '\u2190', uarr: '\u2191', darr: '\u2193', harr: '\u2194', rArr: '\u21d2', lArr: '\u21d0',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', bull: '\u2022', middot: '\u00b7', copy: '\u00a9', reg: '\u00ae',
  trade: '\u2122', euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2', times: '\u00d7', divide: '\u00f7',
  deg: '\u00b0', plusmn: '\u00b1', hearts: '\u2665', check: '\u2713', star: '\u2606', starf: '\u2605', laquo: '\u00ab',
  raquo: '\u00bb', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', sect: '\u00a7', para: '\u00b6',
  frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be', ccedil: '\u00e7', eacute: '\u00e9', aacute: '\u00e1', oacute: '\u00f3',
};

function decode(text: string): string {
  return text.replace(ENTITY_RE, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (value: string) => escapeText(value).replace(/"/g, '&quot;');

type Token =
  | { k: 'open'; name: string; attrs: Array<[string, string]>; selfClose: boolean }
  | { k: 'close'; name: string }
  | { k: 'text'; value: string }
  | { k: 'css'; value: string };

interface Raw {
  name: string;
  attrs: Array<[string, string]>;
  children: Array<Raw | string>;
}

const OPEN_RE = /<([A-Za-z][\w:-]*)/y;
const CLOSE_RE = /<\/([A-Za-z][\w:-]*)[^>]*>/y;
const ATTR_NAME = /[^\s"'>/=]+/y;

/** Splits the HTML into tags and text, recording what is dropped as it goes. */
function tokenize(html: string, dropped: Dropped[]): Token[] {
  const tokens: Token[] = [];
  const lower = html.toLowerCase();
  const n = html.length;
  let i = 0;
  const text = (value: string) => {
    if (value) tokens.push({ k: 'text', value: decode(value) });
  };
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      text(html.slice(i));
      break;
    }
    if (lt > i) text(html.slice(i, lt));
    i = lt;
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (html[i + 1] === '/') {
      CLOSE_RE.lastIndex = i;
      const m = CLOSE_RE.exec(html);
      if (!m) {
        text('<');
        i += 1;
        continue;
      }
      tokens.push({ k: 'close', name: m[1]!.toLowerCase() });
      i = CLOSE_RE.lastIndex;
      continue;
    }
    OPEN_RE.lastIndex = i;
    const m = OPEN_RE.exec(html);
    if (!m) {
      text('<');
      i += 1;
      continue;
    }
    const name = m[1]!.toLowerCase();
    i = OPEN_RE.lastIndex;
    const attrs: Array<[string, string]> = [];
    let selfClose = false;
    let closed = false;
    while (i < n) {
      while (i < n && /\s/.test(html[i]!)) i++;
      if (html[i] === '>') {
        i++;
        closed = true;
        break;
      }
      if (html.startsWith('/>', i)) {
        selfClose = true;
        i += 2;
        closed = true;
        break;
      }
      if (html[i] === '/') {
        i++;
        continue;
      }
      ATTR_NAME.lastIndex = i;
      const an = ATTR_NAME.exec(html);
      if (!an) {
        i++;
        continue;
      }
      i = ATTR_NAME.lastIndex;
      let value = '';
      let j = i;
      while (j < n && /\s/.test(html[j]!)) j++;
      if (html[j] === '=') {
        j++;
        while (j < n && /\s/.test(html[j]!)) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, j + 1);
          value = end < 0 ? html.slice(j + 1) : html.slice(j + 1, end);
          j = end < 0 ? n : end + 1;
        } else {
          const start = j;
          while (j < n && !/[\s>]/.test(html[j]!)) j++;
          value = html.slice(start, j);
        }
        i = j;
      }
      attrs.push([an[0].toLowerCase(), decode(value)]);
    }
    if (!closed) break;
    if (DROP_WITH_CONTENT.has(name)) {
      if (!selfClose && !VOID_LIKE.has(name)) {
        const end = lower.indexOf(`</${name}`, i);
        i = end < 0 ? n : html.indexOf('>', end) + 1 || n;
      }
      dropped.push({ what: `<${name}>`, reason: dropReason(name) });
      continue;
    }
    if (name === 'style' || name === 'script') {
      const end = lower.indexOf(`</${name}`, i);
      const body = end < 0 ? html.slice(i) : html.slice(i, end);
      i = end < 0 ? n : (html.indexOf('>', end) < 0 ? n : html.indexOf('>', end) + 1);
      if (name === 'style') tokens.push({ k: 'css', value: body });
      else dropped.push({ what: '<script>', reason: dropReason('script') });
      continue;
    }
    tokens.push({ k: 'open', name, attrs, selfClose });
  }
  return tokens;
}

function dropReason(name: string): string {
  if (name === 'title') return 'The page title is not content, so its text was removed.';
  if (name === 'script') return 'Scripts are not allowed, so the script was removed.';
  if (['iframe', 'frame', 'frameset', 'object', 'embed', 'applet'].includes(name)) return 'Frames and embedded pages are not allowed, so it was removed.';
  if (name === 'noscript' || name === 'template') return 'Hidden script content is not allowed, so it was removed.';
  if (name === 'use' || name === 'foreignobject') return 'References to outside content are not allowed, so it was removed.';
  return 'This element is not allowed, so it was removed.';
}

/** Turns tokens into a raw tree, closing what was left open and ignoring stray closing tags. */
function buildRaw(tokens: Token[]): Raw {
  const root: Raw = { name: '#root', attrs: [], children: [] };
  const stack: Raw[] = [root];
  for (const token of tokens) {
    const top = stack[stack.length - 1]!;
    if (token.k === 'text') top.children.push(token.value);
    else if (token.k === 'css') continue;
    else if (token.k === 'open') {
      const node: Raw = { name: token.name, attrs: token.attrs, children: [] };
      top.children.push(node);
      if (!token.selfClose && !VOID.has(token.name)) stack.push(node);
    } else {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k]!.name === token.name) {
          stack.length = k;
          break;
        }
      }
    }
  }
  return root;
}

interface Rule {
  selector: string;
  decls: Record<string, string>;
}

/** Simple `.class { property: value }` rules, in source order. Anything else is dropped and reported. */
function parseSheet(css: string, dropped: Dropped[]): Map<string, Record<string, string>> {
  const classes = new Map<string, Record<string, string>>();
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const open = cleaned.indexOf('{', i);
    if (open < 0) break;
    const close = cleaned.indexOf('}', open);
    const selector = cleaned.slice(i, open).trim();
    const body = cleaned.slice(open + 1, close < 0 ? cleaned.length : close);
    i = close < 0 ? cleaned.length : close + 1;
    if (!selector) continue;
    rules.push({ selector, decls: parseDeclarations(body, dropped, true) });
  }
  for (const rule of rules) {
    const selectors = rule.selector.split(',').map((s) => s.trim());
    for (const sel of selectors) {
      const m = /^\.([A-Za-z_][\w-]*)$/.exec(sel);
      if (!m) {
        dropped.push({ what: sel.slice(0, 60), reason: 'Only simple class rules are allowed in a style block, so this rule was removed.' });
        continue;
      }
      classes.set(m[1]!, { ...(classes.get(m[1]!) ?? {}), ...rule.decls });
    }
  }
  return classes;
}

/** Reads `name: value; ...`. Refused properties and values are dropped and reported. */
function parseDeclarations(text: string, dropped: Dropped[], fromSheet = false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) {
      if (part.trim()) dropped.push({ what: part.trim().slice(0, 60), reason: 'That style is not understood, so it was removed.' });
      continue;
    }
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (!name) continue;
    if (!CSS_NAME_RE.test(name) || !CSS_PROPS.has(name)) {
      dropped.push({ what: name, reason: fromSheet ? 'That style property is not allowed, so it was removed.' : `The style "${name}" is not allowed, so it was removed.` });
      continue;
    }
    const problem = cssValueProblem(value, name);
    if (problem) {
      dropped.push({ what: `${name}: ${value.slice(0, 40)}`, reason: problem });
      continue;
    }
    if (value) out[name] = value;
  }
  return out;
}

interface Ctx {
  dropped: Dropped[];
  sheet: Map<string, Record<string, string>>;
  /** Every data-cid in the input, so previous-tree matching never takes one of them. */
  inputIds: Set<string>;
  used: Set<string>;
  prevById: Map<string, DesignElement>;
  prefix: string;
  fresh: number;
  count: number;
}

function freshId(ctx: Ctx): string {
  for (;;) {
    ctx.fresh++;
    const candidate = `${ctx.prefix}${ctx.fresh}`;
    // Not an id the previous tree holds either, so a new element never inherits what a removed one had.
    if (!ctx.used.has(candidate) && !ctx.inputIds.has(candidate) && !ctx.prevById.has(candidate)) return candidate;
  }
}

const wordsOfRaw = (raw: Raw): string => raw.children.filter((c): c is string => typeof c === 'string').join('').replace(/[ \t\r\n\f]+/g, ' ').trim();
const wordsOfEl = (el: DesignElement): string => el.children.filter((c): c is { text: string } => !('tag' in c)).map((c) => c.text).join('').replace(/[ \t\r\n\f]+/g, ' ').trim();

/**
 * The element in the previous children this one replaces: same tag and words at the same place, else same words, else same
 * place. Only elements not claimed by an id in the input, and not already used, can match.
 */
function matchPrevious(parentPrev: DesignElement | undefined, raw: Raw, indexAmongTag: number, ctx: Ctx): DesignElement | undefined {
  if (!parentPrev) return undefined;
  const tag = CANONICAL_TAG.get(raw.name);
  const words = wordsOfRaw(raw);
  const sameTag = parentPrev.children.filter((c): c is DesignElement => 'tag' in c && c.tag === tag);
  const free = sameTag.filter((s) => !ctx.used.has(s.id) && !ctx.inputIds.has(s.id));
  const samePlace = (s: DesignElement) => sameTag.indexOf(s) === indexAmongTag;
  return free.find((s) => wordsOfEl(s) === words && samePlace(s)) ?? free.find((s) => wordsOfEl(s) === words) ?? free.find(samePlace);
}

/** Reads an element. `parentPrev` is the matched previous element of its parent, so the element can be matched among its siblings. */
function buildElement(raw: Raw, parentPrev: DesignElement | undefined, indexAmongTag: number, ctx: Ctx, depth: number): DesignElement | null {
  const tag = CANONICAL_TAG.get(raw.name);
  if (!tag || !TAG_SET.has(tag)) return null;
  if (depth > LIMITS.depth) {
    ctx.dropped.push({ what: `<${raw.name}>`, reason: `Elements may nest at most ${LIMITS.depth} levels deep, so this one was left out.` });
    return null;
  }
  if (ctx.count >= LIMITS.elementsPerBoard) {
    ctx.dropped.push({ what: `<${raw.name}>`, reason: `A board holds at most ${LIMITS.elementsPerBoard.toLocaleString('en-AU')} elements, so the rest was left out.` });
    return null;
  }
  ctx.count++;

  const attrs: Record<string, string> = {};
  let cid: string | undefined;
  const classes: string[] = [];
  let inline: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [name, value] of raw.attrs) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (name === 'data-cid') {
      if (ID_RE.test(value)) cid = value;
      continue;
    }
    if (name === 'class') {
      classes.push(...value.split(/[ \t\r\n\f]+/).filter(Boolean));
      continue;
    }
    if (name === 'style') {
      inline = parseDeclarations(value, ctx.dropped);
      continue;
    }
    if (name.startsWith('xmlns') || name.startsWith('xml:')) continue;
    if (name.startsWith('on')) {
      ctx.dropped.push({ what: name, reason: 'Event attributes are not allowed, so it was removed.' });
      continue;
    }
    const canon = ATTR_CANON.get(name) ?? name;
    if (!ATTR_NAME_RE.test(canon)) continue;
    const problem = attrProblem(canon, value);
    if (problem) {
      ctx.dropped.push({ what: canon, reason: problem });
      continue;
    }
    attrs[canon] = value;
  }
  let style: Record<string, string> = {};
  for (const cls of classes) style = { ...style, ...(ctx.sheet.get(cls) ?? {}) };
  style = { ...style, ...inline };

  // Identity: the input's own id, else the element this one replaces, else a fresh id.
  let id: string;
  const matched = matchPrevious(parentPrev, raw, indexAmongTag, ctx);
  if (cid && !ctx.used.has(cid)) id = cid;
  else if (matched && !ctx.used.has(matched.id)) id = matched.id;
  else id = freshId(ctx);
  ctx.used.add(id);
  const old = ctx.prevById.get(id);

  const children = buildChildren(raw.children, matched, ctx, depth + 1);
  const el: DesignElement = { id, tag, style, children };
  if (Object.keys(attrs).length) el.attrs = attrs;
  if (old) for (const field of DESIGN_FIELDS) if (old[field] !== undefined) (el as unknown as Record<string, unknown>)[field] = old[field];
  return el;
}

/** Replaces unknown and wrapper tags with their content, reporting the ones that were not allowed. */
function flatten(raws: Array<Raw | string>, ctx: Ctx): Array<Raw | string> {
  const out: Array<Raw | string> = [];
  for (const raw of raws) {
    if (typeof raw === 'string') {
      out.push(raw);
      continue;
    }
    if (DROP_WITH_CONTENT.has(raw.name)) continue;
    if (CANONICAL_TAG.has(raw.name)) {
      out.push(raw);
      continue;
    }
    if (!SILENT_WRAP.has(raw.name)) ctx.dropped.push({ what: `<${raw.name}>`, reason: 'This tag is not allowed, so it was removed and its content kept.' });
    out.push(...flatten(raw.children, ctx));
  }
  return out;
}

/** Builds the children of one element, in order, merging text runs and dropping spacing between elements. */
function buildChildren(raws: Array<Raw | string>, parentPrev: DesignElement | undefined, ctx: Ctx, depth: number): DesignNode[] {
  const out: DesignNode[] = [];
  const tagCount = new Map<string, number>();
  for (const raw of flatten(raws, ctx)) {
    if (typeof raw === 'string') {
      const collapsed = raw.replace(/[ \t\r\n\f]+/g, ' ');
      if (!collapsed) continue;
      const last = out[out.length - 1];
      if (last && !('tag' in last)) last.text += collapsed;
      else out.push({ text: collapsed });
      continue;
    }
    const tag = CANONICAL_TAG.get(raw.name)!;
    const index = tagCount.get(tag) ?? 0;
    tagCount.set(tag, index + 1);
    const el = buildElement(raw, parentPrev, index, ctx, depth);
    if (el) out.push(el);
  }
  // A run of spaces between elements is layout, not words.
  if (out.some((n) => 'tag' in n)) return out.filter((n) => 'tag' in n || n.text.trim() !== '');
  return out;
}

function collectInputIds(raw: Raw | string, into: Set<string>): void {
  if (typeof raw === 'string') return;
  for (const [name, value] of raw.attrs) if (name === 'data-cid' && ID_RE.test(value)) into.add(value);
  for (const child of raw.children) collectInputIds(child, into);
}

function indexIds(el: DesignElement, into: Map<string, DesignElement>): void {
  into.set(el.id, el);
  for (const child of el.children) if ('tag' in child) indexIds(child, into);
}

/** Reads HTML into an element tree. The result always has one root element. */
export function readHtml(html: string, options: ReadOptions = {}): ReadResult {
  if (typeof html !== 'string') throw new HtmlError('The HTML must be text.');
  if (html.length > MAX_HTML_CHARS) throw new HtmlError(`The HTML is larger than ${MAX_HTML_CHARS.toLocaleString('en-AU')} characters.`);
  const dropped: Dropped[] = [];
  const tokens = tokenize(html, dropped);
  const sheet = new Map<string, Record<string, string>>();
  for (const token of tokens) if (token.k === 'css') for (const [cls, decls] of parseSheet(token.value, dropped)) sheet.set(cls, { ...(sheet.get(cls) ?? {}), ...decls });
  const raw = buildRaw(tokens);
  const inputIds = new Set<string>();
  collectInputIds(raw, inputIds);
  const prevById = new Map<string, DesignElement>();
  if (options.previous) indexIds(options.previous, prevById);
  const ctx: Ctx = {
    dropped,
    sheet,
    inputIds,
    used: new Set(),
    prevById,
    prefix: options.idPrefix ?? `c${Math.random().toString(36).slice(2, 7)}-`,
    fresh: 0,
    count: 0,
  };
  // A synthetic parent holds the previous root, so the root is matched like any other element.
  const holder: DesignElement | undefined = options.previous ? { id: '#holder', tag: 'div', style: {}, children: [options.previous] } : undefined;
  const top = buildChildren(raw.children, holder, ctx, 1);
  const elements = top.filter((n): n is DesignElement => 'tag' in n);
  const loose = top.some((n) => !('tag' in n));
  if (elements.length === 1 && !loose) return { root: elements[0]!, dropped };
  const wrapperId = freshId(ctx);
  ctx.used.add(wrapperId);
  return { root: { id: wrapperId, tag: 'div', style: {}, children: top }, dropped };
}

export interface WriteOptions {
  /** Turns an asset id into the address the preview can load. Without one, the `asset:<id>` form is kept. */
  asset?: (id: string) => string | undefined;
}

const VOID_OUT = new Set(['br', 'img', 'input', 'hr', 'wbr', 'col']);

/** Writes an element tree as clean HTML: every element carries its `data-cid`, and reading the result gives the same tree. */
export function writeHtml(root: DesignElement, options: WriteOptions = {}): string {
  const write = (el: DesignElement, depth: number): string => {
    const pad = '  '.repeat(depth);
    const attrs: string[] = [`data-cid="${escapeAttr(el.id)}"`];
    // A picture used as a background is written as a variable the preview fills with the picture's address.
    const styles = Object.entries(el.style).map(([k, v]) => `${k}:${options.asset ? v.replace(/asset\(([A-Za-z0-9_-]{1,64})\)/gi, 'var(--asset-$1)') : v}`);
    if (styles.length) attrs.push(`style="${escapeAttr(styles.join(';'))}"`);
    for (const [name, value] of Object.entries(el.attrs ?? {})) {
      if (name === 'src' && options.asset) {
        // A picture is marked with its asset id, so the frame can give it its address when the bytes arrive.
        const m = /^asset:(.+)$/.exec(value);
        if (m) {
          attrs.push(`data-asset="${escapeAttr(m[1]!)}"`);
          const resolved = options.asset(m[1]!);
          if (resolved !== undefined) attrs.push(`src="${escapeAttr(resolved)}"`);
          continue;
        }
      }
      attrs.push(`${name}="${escapeAttr(value)}"`);
    }
    // A hidden element is marked so the preview and the exports leave it out. The rule for it comes first in the markup.
    if (el.hidden) attrs.push('hidden');
    const open = `<${el.tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
    if (VOID_OUT.has(el.tag) && el.children.length === 0) return open;
    if (el.children.length === 0) return `${open}</${el.tag}>`;
    const elementKids = el.children.filter((c): c is DesignElement => 'tag' in c);
    if (elementKids.length === el.children.length) {
      return `${open}\n${elementKids.map((c) => `${pad}  ${write(c, depth + 1)}`).join('\n')}\n${pad}</${el.tag}>`;
    }
    const inner = el.children.map((c) => ('tag' in c ? write(c, depth + 1) : escapeText(c.text))).join('');
    return `${open}${inner}</${el.tag}>`;
  };
  const body = write(root, 0);
  // An author style such as display: flex would beat the browser's own rule for the hidden attribute, so the rule is written.
  return hasHidden(root) ? `<style>[hidden]{display:none !important}</style>${body}` : body;
}

function hasHidden(el: DesignElement): boolean {
  return Boolean(el.hidden) || el.children.some((c) => 'tag' in c && hasHidden(c));
}

/** The fields the HTML does not carry, for a caller that wants to keep them on a rewrite. */
export function designFieldsOf(el: DesignElement): Pick<DesignElement, (typeof DESIGN_FIELDS)[number]> {
  const out: Partial<DesignElement> = {};
  for (const field of DESIGN_FIELDS) if (el[field] !== undefined) (out as Record<string, unknown>)[field] = el[field];
  return out as Pick<DesignElement, (typeof DESIGN_FIELDS)[number]>;
}
