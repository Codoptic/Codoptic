/**
 * Takes out of a copy every text that a visitor cannot see. Each chosen board is drawn in Chromium, in the same frame document a
 * visitor gets, in each state that can be shared, and after each click, hover and focus a visitor can make.
 *
 * The rules are only a quick "surely visible". A text they doubt (hidden by style, a colour close to what is behind it, a
 * picture or gradient behind it, or a box outside the frame) is looked at: the board is drawn with the text, and again with the
 * same text hidden in place (visibility:hidden, same layout). A text whose drawn box changes by a few pixels at 12 levels or more
 * is on show and stays. A text under 4 px is never on show. A scrolling part of the board is scrolled to the text first, as a
 * visitor can scroll it; a clipped part is not. The frame scrolls down, not sideways.
 *
 * Words of select, option and textarea are never taken out: those that are not on show are listed. A board whose combinations of
 * states and clicks go past the limit keeps its unseen texts and lists them as not checked. Every removed text is listed with its
 * board and the start of its words, and can be kept again by its key.
 */
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { BRIDGE_SOURCE } from '@/lib/codesign/bridge';
import { FORWARD_SOURCE, frameCsp, playerSource } from './player';
import type { PlayEntry, ShareBoard, ShareSnapshot } from './snapshot';

/** The one sentence a person sees when the check cannot run. The panel shows it with Try again. */
export const UNCHECKED_MESSAGE = 'Codoptic could not check this design for hidden text, so nothing was shared or changed. Try again. If it keeps happening, restart Codoptic.';

export class HiddenTextUnchecked extends Error {
  constructor() {
    super(UNCHECKED_MESSAGE);
    this.name = 'HiddenTextUnchecked';
  }
}

/** A text the check listed: its key (for "Keep it"), its board and the first 60 characters of it. */
export interface ListedText {
  key: string;
  boardId: string;
  boardName: string;
  text: string;
  /** False for a word no visitor can read (never Keep it): a word in defs, clipPath, mask, symbol or pattern, or a field value. */
  keepable?: boolean;
}

export interface HiddenTextCheck {
  snapshot: ShareSnapshot;
  /** The number of texts taken out. */
  removed: number;
  /** Every text taken out, for the owner's list. */
  removedTexts: ListedText[];
  /** Texts kept because their board could not be tried in every combination. */
  notChecked: ListedText[];
  /** Words of select, option and textarea that are not on show: kept, and listed. */
  notOnShow: ListedText[];
  /** Texts that would have been taken out, and are kept because the person chose Keep it for them. */
  kept: ListedText[];
}

export interface HiddenTextOptions {
  /** Keys of texts the person chose to keep (from removedTexts). */
  keep?: string[];
}

/** Longest the whole check may take, so a board that hangs the browser cannot hold the owner's request. */
const CHECK_MS = 90_000;
/** Most single controls clicked per board. */
export const CLICK_LIMIT = 30;
/** Controls whose ordered pairs are clicked (a pair is two clicks in a row). */
export const CLICK_PAIR_CONTROLS = 5;
/** Most combinations of states tried per board (the starting state, single values and pairs of values). */
export const VARIANT_LIMIT = 40;
/** A picture difference counts when this many pixels change by this many levels of 255. */
const DIFF_LEVEL = 12;
const DIFF_PIXELS = 3;
/** A text colour within this many levels of what is behind it is doubted (the picture decides). */
const CONTRAST_LEVELS = 26;
/**
 * Every text is judged by the picture (true). Measured on a ten-board design with 600 texts: about 2.5 to 2.9 s before, and 3.4 to 3.5 s
 * with every text judged, so the added time is under the 3 s budget. False judges only the texts the quick rules doubt.
 */
const EXAMINE_EVERY_TEXT = true;

const sri = (text: string) => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;

/** The visitor's board document builder, the same text the visitor page carries. */
export const buildDocument = new Function(
  `${playerSource(frameCsp([sri(BRIDGE_SOURCE), sri(FORWARD_SOURCE)]))}\nreturn cdxBoardDocument;`,
)() as (board: { id: string; html: string; play: Record<string, PlayEntry> }, states: Array<{ id: string; start: string }>, css: string) => string;

/**
 * Helpers that run in the browser, as text, installed once per page as window.__cdx. Text nodes are numbered in document order.
 * Hiding a text only wraps it in a span, so the numbers stay the same for every drawing of one board.
 */
const PAGE_LIB = String.raw`(function () {
  var main = document.querySelector('main[data-board]');
  var nodesNow = [];
  var probes = [];
  var stack = [];
  var reveal = {};
  var W = 0, H = 0;
  function textNodes() {
    var w = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, null), out = [], n;
    while ((n = w.nextNode())) {
      if (n.nodeValue.trim() && n.parentElement && !/^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) out.push(n);
    }
    return out;
  }
  function parseRGBA(s) {
    var m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    var p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function revealed(el) {
    for (var e = el; e && e !== main.parentElement; e = e.parentElement) {
      var cid = e.getAttribute && e.getAttribute('data-cid');
      if (cid && reveal[cid]) return true;
    }
    return false;
  }
  function clipsAway(v) {
    if (!v || v === 'none') return false;
    if (/^(circle|ellipse)\(\s*0(px)?\s*[ ,)]/.test(v)) return true;
    var m = /^inset\(([^)]*?)\)$/.exec(v);
    if (!m) return false;
    var parts = m[1].trim().split(/\s+/).map(function (p) { var q = /^(\d+(?:\.\d+)?)%$/.exec(p); return q ? Number(q[1]) : NaN; });
    if (parts.some(function (x) { return isNaN(x); })) return false;
    var t = parts[0], r = parts.length > 1 ? parts[1] : t, b = parts.length > 2 ? parts[2] : t, l = parts.length > 3 ? parts[3] : r;
    return t + b >= 100 || l + r >= 100;
  }
  function clipArea(v) {
    var m = /^rect\(([^)]*)\)$/.exec(v || '');
    if (!m) return null;
    var p = m[1].split(/[ ,]+/).filter(Boolean).map(function (x) { return parseFloat(x); });
    if (p.length !== 4 || p.some(function (x) { return isNaN(x); })) return null;
    return { w: p[1] - p[3], h: p[2] - p[0] };
  }
  function meet(a, b) {
    var l = Math.max(a.l, b.l), t = Math.max(a.t, b.t), r = Math.min(a.r, b.r), bo = Math.min(a.b, b.b);
    return (r - l >= 2 && bo - t >= 2) ? { l: l, t: t, r: r, b: bo } : null;
  }
  function behind(el) {
    for (var e = el; e && e !== document.documentElement; e = e.parentElement) {
      var cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return 'unknown';
      var c = parseRGBA(cs.backgroundColor);
      if (c && c.a >= 0.95) return c;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
  function opaque(e) {
    var cs = getComputedStyle(e);
    if (parseFloat(cs.opacity) < 0.5) return false;
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
    var c = parseRGBA(cs.backgroundColor);
    if (c && c.a >= 0.95) return true;
    return /^(IMG|VIDEO|CANVAS|IFRAME)$/.test(e.tagName.toUpperCase());
  }
  // True when something opaque and drawn above the text covers every point tried.
  function covered(x, y, parent) {
    var above = document.elementsFromPoint(x, y) || [];
    for (var i = 0; i < above.length; i++) {
      var e = above[i];
      if (e === parent || parent.contains(e)) return false;
      if (e.contains(parent)) continue;
      if (opaque(e)) return true;
    }
    return false;
  }
  // The rules' quick verdict. False means doubted, not hidden: the picture decides a doubted text.
  function ruleVisible(node) {
    var parent = node.parentElement;
    var rr = document.createRange();
    rr.selectNodeContents(node);
    var r = rr.getBoundingClientRect();
    var box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    var opacity = 1;
    for (var el = parent; el && el !== main.parentElement; el = el.parentElement) {
      if (el.tagName === 'DETAILS' && !el.open) {
        var summary = el.querySelector(':scope > summary');
        if (!(summary && summary.contains(node))) return true; // a click on the summary opens it
      }
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || el.hasAttribute('hidden')) return revealed(el);
      // Never drawn: defs, clipPath, mask, symbol and pattern. A word inside one cannot be seen, whatever the rules say.
      if (/^(defs|clipPath|mask|symbol|pattern)$/i.test(el.tagName)) return false;
      // A mask can hide everything under it; only the picture tells whether it does.
      var maskImage = cs.maskImage || cs.webkitMaskImage || 'none';
      if (maskImage !== 'none') return false;
      opacity *= parseFloat(cs.opacity);
      if (/opacity\(\s*0(\.0+)?%?\s*\)/.test(cs.filter || '')) return false;
      if (clipsAway(cs.clipPath)) return false;
      if (cs.position === 'absolute' || cs.position === 'fixed') {
        var area = clipArea(cs.clip);
        if (area && (area.w <= 0 || area.h <= 0)) return false;
      }
      if (/^(hidden|clip|auto|scroll)$/.test(cs.overflowX) || /^(hidden|clip|auto|scroll)$/.test(cs.overflowY)) {
        var pr = el.getBoundingClientRect();
        box = meet(box, { l: pr.left, t: pr.top, r: pr.right, b: pr.bottom });
        if (!box) return false;
      }
    }
    var pcs = getComputedStyle(parent);
    if (pcs.visibility === 'hidden' || pcs.visibility === 'collapse') return false;
    if (opacity < 0.05) return false;
    var color = parseRGBA(pcs.color);
    if (color && color.a < 0.05) return false;
    var fill = parseRGBA(pcs.getPropertyValue('-webkit-text-fill-color'));
    if (fill && fill.a < 0.05) return false;
    if (parent instanceof SVGElement && (pcs.fill === 'none' || (parseRGBA(pcs.fill) || { a: 1 }).a < 0.05)) return false;
    box = meet(box, { l: 0, t: 0, r: W, b: H });
    if (!box) return false;
    var cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2;
    var points = [[cx, cy], [box.l + 1, box.t + 1], [box.r - 1, box.t + 1], [box.l + 1, box.b - 1], [box.r - 1, box.b - 1]];
    for (var p = 0; p < points.length; p++) {
      if (!covered(points[p][0], points[p][1], parent)) return true;
    }
    return false;
  }
  // Shown by the rules, or doubted: a colour close to what is behind it, or a picture or gradient behind it.
  function judge(node) {
    var parent = node.parentElement;
    var pcs = getComputedStyle(parent);
    var out = { shown: false, doubt: false, tiny: false, form: !!parent.closest('select,option,textarea') };
    // The words of a textarea are its value: on show when the textarea itself is drawn in the frame.
    var ta = parent.closest('textarea');
    if (ta) {
      var tr = ta.getBoundingClientRect();
      var tcs = getComputedStyle(ta);
      out.shown = tr.width > 0 && tr.height > 0 && tcs.visibility === 'visible' && parseFloat(tcs.opacity) >= 0.05 &&
        tr.right > 0 && tr.bottom > 0 && tr.left < W && tr.top < H;
      return out;
    }
    if (parseFloat(pcs.fontSize) < 4) { out.tiny = true; return out; }
    if (!ruleVisible(node)) { out.doubt = true; return out; }
    var fg = parseRGBA(pcs.color);
    var bg = behind(parent);
    if (bg === 'unknown') { out.doubt = true; return out; }
    if (fg) {
      var a = fg.a;
      var d = Math.max(Math.abs(fg.r * a + bg.r * (1 - a) - bg.r), Math.abs(fg.g * a + bg.g * (1 - a) - bg.g), Math.abs(fg.b * a + bg.b * (1 - a) - bg.b));
      if (d <= ${CONTRAST_LEVELS}) out.doubt = true;
    }
    // Every text that the rules did not name hidden is judged by the picture, not only the texts the rules doubt.
    if (${EXAMINE_EVERY_TEXT}) out.doubt = true;
    out.shown = !out.doubt;
    return out;
  }
  function scrollable(e) {
    var cs = getComputedStyle(e);
    return /^(auto|scroll)$/.test(cs.overflowX) || /^(auto|scroll)$/.test(cs.overflowY);
  }
  // True when a scrolling part of the board hides the text at the moment.
  function scrollerHides(node, r) {
    for (var e = node.parentElement; e && e !== main.parentElement; e = e.parentElement) {
      if (!scrollable(e)) continue;
      var c = e.getBoundingClientRect();
      if (r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom) return true;
    }
    return false;
  }
  function rectOf(i) {
    var rr = document.createRange();
    rr.selectNodeContents(nodesNow[i]);
    var r = rr.getBoundingClientRect();
    return (r.width > 0 && r.height > 0) ? [r.left, r.top, r.right, r.bottom] : null;
  }
  function analyse(args) {
    reveal = {};
    (args.reveal || []).forEach(function (id) { reveal[id] = true; });
    W = args.w; H = args.h;
    nodesNow = textNodes();
    var rows = nodesNow.map(function (node) {
      var j = judge(node);
      var rect = rectOf(nodesNow.indexOf(node));
      j.zero = !rect;
      j.rect = rect;
      // The frame scrolls down (a board taller than its frame); a text below the frame, or in a scrolling part that hides it, is scrolled to.
      j.needScroll = !!rect && ((rect[3] <= 0 || rect[1] >= H) || scrollerHides(node, { left: rect[0], right: rect[2], top: rect[1], bottom: rect[3] }));
      return j;
    });
    return { count: nodesNow.length, rows: rows };
  }
  // Scrolls the scrolling parts, innermost first, and then the frame downwards, until the text can be seen.
  function scrollTo(i) {
    var node = nodesNow[i];
    for (var e = node.parentElement; e && e !== main.parentElement; e = e.parentElement) {
      if (!scrollable(e)) continue;
      var rr = document.createRange(); rr.selectNodeContents(node);
      var r = rr.getBoundingClientRect(), c = e.getBoundingClientRect();
      if (r.top < c.top) e.scrollTop -= c.top - r.top;
      else if (r.bottom > c.bottom) e.scrollTop += r.bottom - c.bottom;
      if (r.left < c.left) e.scrollLeft -= c.left - r.left;
      else if (r.right > c.right) e.scrollLeft += r.right - c.right;
    }
    var rr2 = document.createRange(); rr2.selectNodeContents(node);
    var r2 = rr2.getBoundingClientRect();
    if (r2.top < 0 || r2.bottom > H) window.scrollBy(0, r2.top - 4);
    return rectOf(i);
  }
  function save() {
    var list = [];
    Array.prototype.slice.call(main.querySelectorAll('*')).forEach(function (e) {
      if (e.scrollTop || e.scrollLeft) list.push([e, e.scrollTop, e.scrollLeft]);
    });
    stack.push({ list: list, x: window.scrollX, y: window.scrollY });
    return stack.length;
  }
  function restore() {
    var s = stack.pop();
    if (!s) return false;
    s.list.forEach(function (t) { t[0].scrollTop = t[1]; t[0].scrollLeft = t[2]; });
    window.scrollTo(s.x, s.y);
    return true;
  }
  // Wraps each text in a span that hides it. The span keeps the text's place, so the layout does not move.
  function unhide() {
    probes.forEach(function (s) {
      var p = s.parentNode;
      if (!p) return;
      while (s.firstChild) p.insertBefore(s.firstChild, s);
      p.removeChild(s);
    });
    probes = [];
    return true;
  }
  function hide(indexes) {
    unhide();
    indexes.forEach(function (i) {
      var node = nodesNow[i];
      if (!node || !node.parentNode) return;
      var s = document.createElement('span');
      s.setAttribute('data-cdx-probe', '');
      s.style.visibility = 'hidden';
      node.parentNode.insertBefore(s, node);
      s.appendChild(node);
      probes.push(s);
    });
    return probes.length;
  }
  function focusText(i) {
    var node = nodesNow[i];
    var el = node && node.parentElement.closest('a[href],button,input,select,textarea,summary,[tabindex]');
    if (!el) return false;
    el.focus();
    return document.activeElement === el;
  }
  function blur() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    return true;
  }
  function controls() {
    var list = Array.prototype.slice.call(main.querySelectorAll('input[type=checkbox],input[type=radio],label,summary,[role=tab],[role=button],button,details'));
    var out = [];
    list.forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    });
    return out;
  }
  function texts() {
    return textNodes().map(function (n) { return n.nodeValue.trim(); });
  }
  // The play rules a visitor's frame runs once the host starts it: a when-rule hides an element unless its state is set, and a press
  // sets states or shows, hides and toggles elements. The check runs them without a host, so it sees the board a visitor sees.
  function cdxPlay() {
    if (!window.__cdxPlay) {
      var el = document.getElementById('cdx-play');
      window.__cdxPlay = el ? JSON.parse(el.textContent) : { states: {}, elements: {} };
    }
    return window.__cdxPlay;
  }
  function applyWhen() {
    var p = cdxPlay();
    Object.keys(p.elements || {}).forEach(function (id) {
      var spec = p.elements[id];
      if (!spec || !spec.when) return;
      var el = document.querySelector('[data-cid="' + id + '"]');
      if (el) el.hidden = p.states[spec.when.state] !== spec.when.is;
    });
  }
  function init() {
    applyWhen();
    document.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-cid]') : null;
      if (!t) return;
      var p = cdxPlay();
      var spec = p.elements[t.getAttribute('data-cid')];
      if (!spec || !spec.interactions) return;
      spec.interactions.forEach(function (a) {
        if (a.on !== 'press') return;
        if (a.do === 'set') { p.states[a.state] = a.value; return; }
        if (a.do === 'show' || a.do === 'hide' || a.do === 'toggle') {
          var el = document.querySelector('[data-cid="' + a.element + '"]');
          if (el) el.hidden = a.do === 'toggle' ? !el.hidden : a.do === 'hide';
        }
      });
      applyWhen();
    });
    return true;
  }
  // Placeholders and typed values of fields that are not drawn (hidden by style or with no box): listed, never removed.
  function fieldWords() {
    var out = [];
    Array.prototype.slice.call(main.querySelectorAll('input,textarea')).forEach(function (el) {
      if (el.tagName === 'INPUT' && /^(hidden|submit|button|reset|image|checkbox|radio|file|password)$/i.test(el.type)) return;
      var word = (el.tagName === 'INPUT' && el.value) ? el.value : (el.getAttribute('placeholder') || '');
      word = word.trim();
      if (!word) return;
      var r = el.getBoundingClientRect();
      var drawn = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible';
      if (!drawn) out.push(word);
    });
    return out;
  }
  // Which texts sit inside a part that is never drawn (defs, clipPath, mask, symbol, pattern), in the same order as texts().
  function neverDrawn() {
    return textNodes().map(function (n) { return !!n.parentElement.closest('defs,clipPath,mask,symbol,pattern'); });
  }
  // The value of a field no visitor reads as text (hidden, checkbox, radio, password, file) is taken out of the copy. Returns the words.
  function dropValues() {
    var out = [];
    Array.prototype.slice.call(main.querySelectorAll('input')).forEach(function (el) {
      if (!/^(hidden|checkbox|radio|password|file)$/i.test(el.type)) return;
      var word = (el.getAttribute('value') || '').trim();
      // A password box shows dots, so the copy shows dots too: always eight, as the real number is the owner's.
      if (word && /^password$/i.test(el.type)) el.setAttribute('value', '********');
      else el.removeAttribute('value');
      if (word) out.push(word);
    });
    return out;
  }
  function removeAt(indexes) {
    var nodes = textNodes(), removed = 0;
    indexes.forEach(function (i) { var n = nodes[i]; if (n && n.parentNode) { n.parentNode.removeChild(n); removed += 1; } });
    return { removed: removed, html: main.innerHTML };
  }
  window.__cdx = { analyse: analyse, rectOf: rectOf, scrollTo: scrollTo, save: save, restore: restore, hide: hide, unhide: unhide,
    focusText: focusText, blur: blur, controls: controls, texts: texts, fieldWords: fieldWords, neverDrawn: neverDrawn, dropValues: dropValues, removeAt: removeAt, init: init };
  return true;
})()`;

interface Row {
  shown: boolean;
  doubt: boolean;
  tiny: boolean;
  form: boolean;
  zero: boolean;
  rect: [number, number, number, number] | null;
  needScroll: boolean;
}

interface Shot {
  width: number;
  height: number;
  data: Buffer;
}

/** The starting states, and the states with each value a press can set, alone and in pairs. */
export function planVariants(board: ShareBoard, states: ShareSnapshot['states']): { variants: Array<Array<{ id: string; start: string }>>; complete: boolean } {
  const base = states.map((s) => ({ ...s }));
  const singles: Array<{ state: string; value: string }> = [];
  const seen = new Set<string>();
  const add = (state: string, value: string) => {
    const key = `${state}=${value}`;
    if (seen.has(key) || !base.some((s) => s.id === state)) return;
    seen.add(key);
    singles.push({ state, value });
  };
  // Only a press can set a state (the starting values are in the base variant). A when-rule's value is not reachable by itself.
  for (const entry of Object.values(board.play)) {
    for (const action of entry.interactions ?? []) if (action.do === 'set') add(action.state, action.value);
  }
  const combos: Array<Array<{ state: string; value: string }>> = [[], ...singles.map((s) => [s])];
  for (let i = 0; i < singles.length; i += 1) {
    for (let j = i + 1; j < singles.length; j += 1) {
      if (singles[i]!.state !== singles[j]!.state) combos.push([singles[i]!, singles[j]!]);
    }
  }
  const withValues = (pairs: Array<{ state: string; value: string }>) =>
    base.map((s) => pairs.reduce((acc, p) => (p.state === s.id ? { id: s.id, start: p.value } : acc), s));
  return { variants: combos.slice(0, VARIANT_LIMIT).map(withValues), complete: combos.length <= VARIANT_LIMIT };
}

/** The variants of one board (for callers that only need the list). */
export function stateVariants(board: ShareBoard, states: ShareSnapshot['states']): Array<Array<{ id: string; start: string }>> {
  return planVariants(board, states).variants;
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HiddenTextUnchecked()), CHECK_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The revealing ids of the board: the elements a press or a rule shows, hides or toggles. */
function revealIds(board: ShareBoard): string[] {
  const ids = new Set<string>();
  for (const entry of Object.values(board.play)) {
    for (const action of entry.interactions ?? []) {
      if ((action.do === 'show' || action.do === 'hide' || action.do === 'toggle') && 'element' in action) ids.add(action.element);
    }
  }
  return [...ids];
}

async function openPage(context: BrowserContext, board: ShareBoard, css: string, states: Array<{ id: string; start: string }>): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: Math.max(1, Math.round(board.w)), height: Math.max(1, Math.round(board.h)) });
  await page.setContent(buildDocument(board, states, css), { waitUntil: 'load' });
  await page.evaluate(PAGE_LIB);
  await page.evaluate('window.__cdx.init()');
  return page;
}

/**
 * Waits until the page has been drawn as it now is. On a busy computer a picture taken straight after a scroll showed the page before
 * it, and a text a visitor can see was left out of the copy 36 times in 144 (2 January 2027). Two frames: the first may be under way.
 */
const DRAWN = `new Promise(function (done) {
  setTimeout(done, 2000);
  requestAnimationFrame(function () { requestAnimationFrame(function () { done(); }); });
})`;

async function shot(page: Page): Promise<Shot> {
  await page.evaluate(DRAWN);
  const png = PNG.sync.read(await page.screenshot({ type: 'png' }));
  return { width: png.width, height: png.height, data: png.data };
}

/** True when enough pixels inside the rectangle change by the visible level between the two pictures. */
function differs(a: Shot, b: Shot, rect: [number, number, number, number]): boolean {
  const [l, t, r, bottom] = rect;
  const x0 = Math.max(0, Math.floor(l));
  const x1 = Math.min(a.width, Math.ceil(r));
  const y0 = Math.max(0, Math.floor(t));
  const y1 = Math.min(a.height, Math.ceil(bottom));
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const k = (y * a.width + x) * 4;
      const level = Math.max(Math.abs(a.data[k]! - b.data[k]!), Math.abs(a.data[k + 1]! - b.data[k + 1]!), Math.abs(a.data[k + 2]! - b.data[k + 2]!));
      if (level >= DIFF_LEVEL) {
        count += 1;
        if (count >= DIFF_PIXELS) return true;
      }
    }
  }
  return false;
}

/** Texts that can share one picture: their boxes do not touch, so hiding all of them changes only their own boxes. */
function packGroups(indexes: number[], rows: Row[]): number[][] {
  const groups: Array<{ members: number[]; boxes: Array<[number, number, number, number]> }> = [];
  for (const i of indexes) {
    const [l, t, r, b] = rows[i]!.rect!;
    const fit = groups.find((g) => g.boxes.every(([gl, gt, gr, gb]) => !(l < gr + 1 && r + 1 > gl && t < gb + 1 && b + 1 > gt)));
    if (fit) {
      fit.members.push(i);
      fit.boxes.push([l, t, r, b]);
    } else {
      groups.push({ members: [i], boxes: [[l, t, r, b]] });
    }
  }
  return groups.map((g) => g.members);
}

/**
 * Which texts are on show in the page as it is now. The rules settle a text they see clearly. A doubted text is settled by the
 * picture: in place, or after scrolling to it when it is below the frame or a scrolling part hides it.
 */
async function seenNow(page: Page, args: { w: number; h: number; reveal: string[] }): Promise<{ count: number; rows: Row[]; seen: boolean[] }> {
  const analysis = (await page.evaluate(`window.__cdx.analyse(${JSON.stringify(args)})`)) as { count: number; rows: Row[] };
  const rows = analysis.rows;
  const seen = rows.map((r) => r.shown);
  const doubted = (r: Row) => !r.shown && !r.tiny && !r.zero && r.rect !== null;
  const inPlace = rows.map((r, i) => (doubted(r) && !r.needScroll ? i : -1)).filter((i) => i >= 0);
  if (inPlace.length > 0) {
    const base = await shot(page);
    for (const group of packGroups(inPlace, rows)) {
      await page.evaluate(`window.__cdx.hide(${JSON.stringify(group)})`);
      const hidden = await shot(page);
      await page.evaluate('window.__cdx.unhide()');
      for (const i of group) if (differs(base, hidden, rows[i]!.rect!)) seen[i] = true;
    }
  }
  const scrolled = rows.map((r, i) => (doubted(r) && r.needScroll ? i : -1)).filter((i) => i >= 0);
  for (const i of scrolled) {
    await page.evaluate('window.__cdx.save()');
    try {
      const rect = (await page.evaluate(`window.__cdx.scrollTo(${i})`)) as [number, number, number, number] | null;
      if (rect) {
        const base = await shot(page);
        await page.evaluate(`window.__cdx.hide([${i}])`);
        const hidden = await shot(page);
        await page.evaluate('window.__cdx.unhide()');
        if (differs(base, hidden, rect)) seen[i] = true;
      }
    } finally {
      await page.evaluate('window.__cdx.restore()');
    }
  }
  return { count: analysis.count, rows, seen };
}

/** Clicks the given controls in order, in a fresh drawing of the starting state, and judges the texts if the picture changed. */
async function clickedSeen(
  context: BrowserContext,
  board: ShareBoard,
  css: string,
  start: Array<{ id: string; start: string }>,
  clicks: Array<{ x: number; y: number }>,
  baseline: Shot,
  args: { w: number; h: number; reveal: string[] },
): Promise<{ count: number; seen: boolean[] } | null> {
  const page = await openPage(context, board, css, start);
  try {
    for (const c of clicks) {
      await page.mouse.click(c.x, c.y);
      await page.waitForTimeout(30);
    }
    const after = await shot(page);
    if (after.data.equals(baseline.data)) return null;
    const result = await seenNow(page, args);
    return { count: result.count, seen: result.seen };
  } finally {
    await page.close();
  }
}

/** Clicks the given controls in a fresh drawing, judges the texts when the picture changed, and lists the controls it shows now. */
async function controlsAfter(
  context: BrowserContext,
  board: ShareBoard,
  css: string,
  start: Array<{ id: string; start: string }>,
  clicks: Array<{ x: number; y: number }>,
  baseline: Shot,
  args: { w: number; h: number; reveal: string[] },
): Promise<{ result: { count: number; seen: boolean[] } | null; controls: Array<{ x: number; y: number }> }> {
  const page = await openPage(context, board, css, start);
  try {
    for (const c of clicks) {
      await page.mouse.click(c.x, c.y);
      await page.waitForTimeout(30);
    }
    const after = await shot(page);
    const result = after.data.equals(baseline.data) ? null : await seenNow(page, args);
    const controls = (await page.evaluate('window.__cdx.controls()')) as Array<{ x: number; y: number }>;
    return { result: result ? { count: result.count, seen: result.seen } : null, controls };
  } finally {
    await page.close();
  }
}

/** The result of the check for one board: which texts were on show, and whether every combination was tried. */
interface BoardJudgement {
  count: number;
  seen: boolean[];
  form: boolean[];
  complete: boolean;
  texts: string[];
  /** Input values and placeholders that are not on show in the starting state: kept, and listed. */
  attrsNotOnShow: string[];
}

/**
 * Checks one board: each state that can be shared, then (when something is still unseen) each hover and focus in the starting
 * state, then each click and each pair of clicks. A text seen in any of them is on show.
 */
async function judgeBoard(context: BrowserContext, board: ShareBoard, css: string, states: ShareSnapshot['states']): Promise<BoardJudgement> {
  const plan = planVariants(board, states);
  const args = { w: Math.round(board.w), h: Math.round(board.h), reveal: revealIds(board) };
  const start = plan.variants[0]!;
  let count = -1;
  let seen: boolean[] = [];
  let form: boolean[] = [];
  let texts: string[] = [];
  let attrsNotOnShow: string[] = [];
  let complete = plan.complete;
  const absorb = (result: { count: number; seen: boolean[] }) => {
    if (count === -1) count = result.count;
    else if (result.count !== count) throw new HiddenTextUnchecked();
    if (seen.length === 0) seen = result.seen.slice();
    else result.seen.forEach((v, i) => { if (v) seen[i] = true; });
  };
  const unseenIndexes = (): number[] => seen.map((v, i) => (v || form[i] ? -1 : i)).filter((i) => i >= 0);
  const absorbed = (result: { count: number; seen: boolean[] } | null) => {
    if (result) absorb(result);
  };

  // 1. Each state that can be shared, alone and in pairs. The first one is the starting state, where the interactions are tried.
  let baseline: Shot | null = null;
  let controls: Array<{ x: number; y: number }> = [];
  for (let v = 0; v < plan.variants.length; v += 1) {
    const page = await openPage(context, board, css, plan.variants[v]!);
    try {
      const result = await seenNow(page, args);
      if (form.length === 0) form = result.rows.map((r) => r.form);
      absorb(result);
      if (v === 0) {
        texts = (await page.evaluate('window.__cdx.texts()')) as string[];
        attrsNotOnShow = (await page.evaluate('window.__cdx.fieldWords()')) as string[];
        baseline = await shot(page);
        controls = (await page.evaluate('window.__cdx.controls()')) as Array<{ x: number; y: number }>;
        const pending = unseenIndexes();
        if (pending.length > 0) {
          // 2. Each hover and each focus on an unseen text, in the starting state.
          for (const i of pending) {
            const rect = result.rows[i]!.rect;
            if (!rect || result.rows[i]!.needScroll) continue;
            await page.mouse.move((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
            const hovered = await shot(page);
            if (!hovered.data.equals(baseline.data)) absorb(await seenNow(page, args));
            await page.mouse.move(0, 0);
            if (!seen[i] && (await page.evaluate(`window.__cdx.focusText(${i})`))) {
              const focused = await shot(page);
              if (!focused.data.equals(baseline.data)) absorb(await seenNow(page, args));
              await page.evaluate('window.__cdx.blur()');
            }
          }
        }
      }
    } finally {
      await page.close();
    }
  }
  // 3. Clicks in the starting state: each control alone, then two in a row, once something is still unseen.
  if (baseline && unseenIndexes().length > 0) {
    const shots = baseline;
    if (controls.length > CLICK_LIMIT || controls.length > CLICK_PAIR_CONTROLS) complete = false;
    const singles = controls.slice(0, CLICK_LIMIT);
    for (const c of singles) {
      if (unseenIndexes().length === 0) break;
      absorbed(await clickedSeen(context, board, css, start, [c], shots, args));
    }
    // 4. Two clicks in a row: the first click, then each control the drawing shows after it (the first few only).
    const firsts = singles.slice(0, CLICK_PAIR_CONTROLS);
    for (const a of firsts) {
      if (unseenIndexes().length === 0) break;
      const after = await controlsAfter(context, board, css, start, [a], shots, args);
      absorbed(after.result);
      if (after.controls.length > CLICK_PAIR_CONTROLS) complete = false;
      for (const b of after.controls.slice(0, CLICK_PAIR_CONTROLS)) {
        if (unseenIndexes().length === 0) break;
        absorbed(await clickedSeen(context, board, css, start, [a, b], shots, args));
      }
    }
  }
  return { count, seen, form, complete, texts, attrsNotOnShow };
}

/** Removes the unseen texts of one board. Kept texts, texts of select and textarea, and boards not checked in every combination are not removed. */
async function cleanBoard(
  context: BrowserContext,
  board: ShareBoard,
  css: string,
  states: ShareSnapshot['states'],
  keep: Set<string>,
): Promise<{ html: string; removedTexts: ListedText[]; notChecked: ListedText[]; notOnShow: ListedText[]; kept: ListedText[] }> {
  const judged = await judgeBoard(context, board, css, states);
  const page = await context.newPage();
  try {
    await page.setContent(`<!doctype html><html><body><main data-board="${board.id}">${board.html}</main></body></html>`, { waitUntil: 'load' });
    await page.evaluate(PAGE_LIB);
    const texts = (await page.evaluate('window.__cdx.texts()')) as string[];
    if (texts.length !== judged.count) throw new HiddenTextUnchecked();
    const never = (await page.evaluate('window.__cdx.neverDrawn()')) as boolean[];
    if (never.length !== texts.length) throw new HiddenTextUnchecked();
    const removeIdx: number[] = [];
    const removedTexts: ListedText[] = [];
    const notChecked: ListedText[] = [];
    const notOnShow: ListedText[] = [];
    const kept: ListedText[] = [];
    // The same words can stand twice on a board: each unseen one is numbered among its equals, never by its place on the board.
    const met = new Map<string, number>();
    const nth = (text: string) => {
      const words = text.trim();
      const n = met.get(words) ?? 0;
      met.set(words, n + 1);
      return n;
    };
    texts.forEach((text, i) => {
      if (judged.seen[i]) return;
      const listed: ListedText = { key: keyOf(board.id, nth(text), text), boardId: board.id, boardName: board.name, text: text.replace(/\s+/g, ' ').slice(0, 60) };
      if (judged.form[i]) {
        notOnShow.push(listed);
        return;
      }
      // A word in a part that is never drawn is taken out at once, and cannot be kept.
      if (never[i]) {
        removeIdx.push(i);
        removedTexts.push({ ...listed, keepable: false });
        return;
      }
      if (keep.has(listed.key)) {
        kept.push(listed);
        return;
      }
      if (!judged.complete) {
        notChecked.push(listed);
        return;
      }
      removeIdx.push(i);
      removedTexts.push(listed);
    });
    judged.attrsNotOnShow.forEach((word, i) => {
      notOnShow.push({ key: keyOf(board.id, -1 - i, word), boardId: board.id, boardName: board.name, text: word.replace(/\s+/g, ' ').slice(0, 60) });
    });
    const values = (await page.evaluate('window.__cdx.dropValues()')) as string[];
    values.forEach((word, i) => {
      removedTexts.push({ key: keyOf(board.id, -1000 - i, word), boardId: board.id, boardName: board.name, text: word.replace(/\s+/g, ' ').slice(0, 60), keepable: false });
    });
    const result = (await page.evaluate(`window.__cdx.removeAt(${JSON.stringify(removeIdx)})`)) as { removed: number; html: string };
    if (result.removed !== removeIdx.length) throw new HiddenTextUnchecked();
    return { html: result.html, removedTexts, notChecked, notOnShow, kept };
  } finally {
    await page.close();
  }
}

/**
 * A stable key for one text: its board, its number among the unseen texts with the same words, and a short hash of its words.
 * Its place on the board is not in it, so a Keep it still holds after other texts are added or taken away.
 */
export function keyOf(boardId: string, nth: number, text: string): string {
  return `${boardId}:${nth}:${createHash('sha256').update(text.trim(), 'utf8').digest('hex').slice(0, 12)}`;
}

/**
 * The copy with every unseen text taken out. Throws HiddenTextUnchecked when no browser can draw the boards, so the caller makes
 * no link. The result lists what was taken out, what was kept because a board was not checked in every combination, and the
 * words of select and textarea that are not on show.
 */
export async function removeHiddenText(snapshot: ShareSnapshot, options: HiddenTextOptions = {}): Promise<HiddenTextCheck> {
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    // No browser here (not installed, or it will not start): nothing can be checked, so nothing is shared.
    throw new HiddenTextUnchecked();
  }
  const keep = new Set(options.keep ?? []);
  try {
    return await withTimeout(
      (async (): Promise<HiddenTextCheck> => {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', (route) => route.abort());
        try {
          const boards: ShareBoard[] = [];
          const removedTexts: ListedText[] = [];
          const notChecked: ListedText[] = [];
          const notOnShow: ListedText[] = [];
          const kept: ListedText[] = [];
          for (const board of snapshot.boards) {
            const cleaned = await cleanBoard(context, board, snapshot.css, snapshot.states, keep);
            removedTexts.push(...cleaned.removedTexts);
            notChecked.push(...cleaned.notChecked);
            notOnShow.push(...cleaned.notOnShow);
            kept.push(...cleaned.kept);
            boards.push({ ...board, html: cleaned.html });
          }
          return { snapshot: { ...snapshot, boards }, removed: removedTexts.length, removedTexts, notChecked, notOnShow, kept };
        } finally {
          await context.close();
        }
      })(),
    );
  } finally {
    await browser.close().catch(() => undefined);
  }
}
