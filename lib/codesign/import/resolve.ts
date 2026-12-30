/**
 * Keeps the look of a model's own page. The page is loaded offline in the headless browser, scripts off, at the board's exact
 * size, so its <style> rules, classes, variables and vh/vw/% units are resolved by the browser. Each element's resolved style
 * is then written inline, only where it differs from a blank element of the same tag. The page's html and body styles go to the
 * board root. Hover, media-query-at-other-sizes and animation are not kept: they are about the page in use, not the board.
 */
import type { Browser } from 'playwright';
import { closeBrowser, openBrowser } from '../look/draw';

/** Properties kept. Shorthands are left out: their longhands say the same thing. */
export const KEPT_PROPERTIES = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'box-sizing', 'width', 'height',
  'min-width', 'min-height', 'max-width', 'max-height', 'overflow-x', 'overflow-y',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
  'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'word-spacing',
  'text-align', 'text-transform', 'text-decoration-line', 'text-decoration-color', 'text-indent', 'white-space',
  'text-overflow', 'box-shadow', 'opacity', 'visibility', 'vertical-align', 'list-style-type',
  'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'align-self', 'row-gap', 'column-gap',
  'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-auto-flow', 'grid-auto-rows', 'grid-auto-columns', 'justify-items', 'justify-self', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end',
  'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'object-fit', 'object-position', 'transform',
];

/** Elements that never appear on a board. */
const SKIPPED = new Set(['script', 'style', 'link', 'meta', 'title', 'template', 'noscript', 'iframe', 'object', 'embed', 'base']);
const VOID = new Set(['img', 'br', 'hr', 'input', 'source', 'track', 'wbr', 'col']);

export interface ResolveResult {
  /** One root element holding the page, with its styles written inline. */
  html: string;
  /** What was left out, one line each, for the reply to the model. */
  notes: string[];
}

/** The one browser the resolver keeps open, shared by every board. */
let shared: Promise<Browser> | undefined;
function browser(): Promise<Browser> {
  shared ??= openBrowser();
  return shared;
}

/** Closes the shared browser, for tests and shutdown. */
export async function closeResolver(): Promise<void> {
  const b = shared;
  shared = undefined;
  if (b) await closeBrowser(await b);
}

/** The in-page work, as a string the browser evaluates. Pure DOM: no network, no scripts. */
const RESOLVE_IN_PAGE = `(args) => {
  const KEPT = args.kept;
  const SKIPPED = new Set(args.skipped);
  const VOID = new Set(args.voidTags);
  const notes = [];
  const defaults = new Map();
  // Blank elements live in an empty document, so the page's own rules (its body padding, for one) cannot make them look like defaults.
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  document.documentElement.appendChild(frame);
  const empty = frame.contentDocument;
  const blank = (tag) => {
    if (!defaults.has(tag)) {
      // The html and body defaults are the frame's own, not a nested element's (a nested body would take the body's default margin).
      const own = tag === 'html' || tag === 'body';
      const e = own ? (tag === 'html' ? empty.documentElement : empty.body) : empty.createElement(tag);
      if (!own) empty.body.appendChild(e);
      const cs = frame.contentWindow.getComputedStyle(e);
      const d = {};
      for (const p of KEPT) d[p] = cs.getPropertyValue(p);
      if (!own) e.remove();
      defaults.set(tag, d);
    }
    return defaults.get(tag);
  };
  const declare = (cs, tag) => {
    const d = blank(tag);
    const out = [];
    for (const p of KEPT) {
      const v = cs.getPropertyValue(p);
      if (v && v !== d[p]) out.push(p + ':' + v);
    }
    return out.join(';');
  };
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const pseudo = (el, which) => {
    const cs = getComputedStyle(el, which);
    const c = cs.content;
    if (!c || c === 'none' || c === 'normal') return '';
    const m = /^"(.*)"$/.exec(c) || /^'(.*)'$/.exec(c);
    if (!m) { notes.push('A ' + which + ' decoration with no text was left out.'); return ''; }
    const text = m[1].replace(/\\\\"/g, '"');
    return '<span style="' + esc(declare(cs, 'span')) + '">' + esc(text) + '</span>';
  };
  const ser = (node) => {
    if (node.nodeType === 3) return esc(node.nodeValue || '');
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    if (SKIPPED.has(tag)) { if (tag !== 'title' && tag !== 'meta' && tag !== 'link' && tag !== 'base') notes.push('A ' + tag + ' was left out.'); return ''; }
    const cs = getComputedStyle(node);
    if (cs.display === 'none') return '';
    const attrs = [];
    for (const a of Array.from(node.attributes)) {
      const n = a.name.toLowerCase();
      if (n === 'style' || n === 'class' || n === 'id' || n.startsWith('on')) continue;
      attrs.push(' ' + n + '="' + esc(a.value) + '"');
    }
    // Text that wraps needs its own height: a fixed height from this layout would make the next block overlap it.
    const textOnly = Array.from(node.children).every((c) => c.nodeType !== 1);
    let style = declare(cs, tag);
    if (textOnly) style = style.split(';').filter((d) => !/^(height|min-height|max-height):/.test(d)).join(';');
    attrs.push(' style="' + esc(style) + '"');
    if (VOID.has(tag)) return '<' + tag + attrs.join('') + '>';
    const before = pseudo(node, '::before');
    const inner = Array.from(node.childNodes).map(ser).join('');
    const after = pseudo(node, '::after');
    return '<' + tag + attrs.join('') + '>' + before + inner + after + '</' + tag + '>';
  };
  const body = document.body;
  const rootCs = getComputedStyle(body);
  const htmlCs = getComputedStyle(document.documentElement);
  const htmlBg = ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat'].map((p) => (htmlCs.getPropertyValue(p) !== blank('html')[p] ? p + ':' + htmlCs.getPropertyValue(p) : '')).filter(Boolean).join(';');
  // The root keeps the body's own box, as the browser laid it out (size, margin, padding); the board frame clips it.
  // The margin is always written: a board frame has none, so the page's own (even its default 8px) must be on the root.
  const margins = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'].map((p) => p + ':' + rootCs.getPropertyValue(p)).join(';');
  const rootStyle = [htmlBg, declare(rootCs, 'body'), margins, 'position:relative', 'overflow:hidden'].filter(Boolean).join(';');
  const kids = Array.from(body.childNodes).map(ser).join('');
  frame.remove();
  return { html: '<div style="' + esc(rootStyle) + '">' + kids + '</div>', notes };
}`;

/** Resolves a model's page at the board's size. Never throws: on any failure the page's own text is returned with a note. */
export async function resolvePage(html: string, size: { w: number; h: number }, getBrowser: () => Promise<Browser> = browser): Promise<ResolveResult> {
  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width: Math.round(size.w), height: Math.round(size.h) }, deviceScaleFactor: 1, javaScriptEnabled: false });
  try {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`, { waitUntil: 'load', timeout: 5000 });
    const out = (await page.evaluate(`(${RESOLVE_IN_PAGE})(${JSON.stringify({ kept: KEPT_PROPERTIES, skipped: [...SKIPPED], voidTags: [...VOID], w: Math.round(size.w), h: Math.round(size.h) })})`)) as ResolveResult;
    return { html: out.html, notes: [...new Set(out.notes)] };
  } catch (err) {
    return { html, notes: [`The page could not be laid out, so its own markup was used as it was: ${err instanceof Error ? err.message : String(err)}`] };
  } finally {
    await page.close();
  }
}
