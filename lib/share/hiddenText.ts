/**
 * Takes out of a copy every text that a visitor cannot see. The static list in snapshot.ts is a first step; this is the check
 * that counts. Each chosen board is drawn in Chromium, in the same frame document a visitor gets (the player, its rules and its
 * states), once for the starting state and once for each value a state can take. Every text is then judged on what is drawn:
 * no box, outside the frame, clipped away, transparent, the colour of what is behind it, or under an opaque thing. A text a
 * click, a hover, a focus or a closed part's summary shows is kept. A text is removed only when it is unseen in every state and
 * every interaction tried. Without a browser nothing is checked, so the error says so and no link is made.
 */
import { createHash } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { BRIDGE_SOURCE } from '@/lib/codesign/bridge';
import { FORWARD_SOURCE, frameCsp, playerSource } from './player';
import type { PlayEntry, ShareBoard, ShareSnapshot } from './snapshot';

/** The one sentence a person sees when the check cannot run. The panel shows it with Try again. */
export const UNCHECKED_MESSAGE = 'Codoptic could not check this design for hidden text';

export class HiddenTextUnchecked extends Error {
  constructor() {
    super(UNCHECKED_MESSAGE);
    this.name = 'HiddenTextUnchecked';
  }
}

/** Longest the whole check may take, so a board that hangs the browser cannot hold the owner's request. */
const CHECK_MS = 90_000;
/** Most controls clicked per board state (each click draws the board again). */
const CLICKS_PER_BOARD = 30;

const sri = (text: string) => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;

/** The visitor's board document builder, the same text the visitor page carries. */
export const buildDocument = new Function(
  `${playerSource(frameCsp([sri(BRIDGE_SOURCE), sri(FORWARD_SOURCE)]))}\nreturn cdxBoardDocument;`,
)() as (board: { id: string; html: string; play: Record<string, PlayEntry> }, states: Array<{ id: string; start: string }>, css: string) => string;

/**
 * Runs in the browser (as text, so the bundler adds nothing to it). Returns, for each text node of the board in document order,
 * whether it can be seen. `only` limits the answer to some indexes; the others are null.
 */
const PROBE = `(function (args) {
  var main = document.querySelector('main[data-board]');
  var reveal = {};
  args.reveal.forEach(function (id) { reveal[id] = true; });
  var walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, null);
  var nodes = [];
  var n;
  while ((n = walker.nextNode())) {
    if (n.nodeValue.trim() && n.parentElement && !/^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) nodes.push(n);
  }
  function parseRGBA(s) {
    var m = /rgba?\\(([^)]+)\\)/.exec(s || '');
    if (!m) return null;
    var p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number);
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
    if (/^(circle|ellipse)\\(\\s*0(px)?\\s*[ ,)]/.test(v)) return true;
    var m = /^inset\\(([^)]*?)\\)$/.exec(v);
    if (!m) return false;
    var parts = m[1].trim().split(/\\s+/).map(function (p) { var q = /^(\\d+(?:\\.\\d+)?)%$/.exec(p); return q ? Number(q[1]) : NaN; });
    if (parts.some(function (x) { return isNaN(x); })) return false;
    var t = parts[0], r = parts.length > 1 ? parts[1] : t, b = parts.length > 2 ? parts[2] : t, l = parts.length > 3 ? parts[3] : r;
    return t + b >= 100 || l + r >= 100;
  }
  function clipArea(v) {
    var m = /^rect\\(([^)]*)\\)$/.exec(v || '');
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
  // True when something opaque and drawn above the text covers this point.
  function covered(x, y, parent) {
    var stack = document.elementsFromPoint(x, y);
    for (var i = 0; i < stack.length; i++) {
      var e = stack[i];
      if (e === parent || parent.contains(e)) return false;
      if (e.contains(parent)) continue;
      if (opaque(e)) return true;
    }
    return false;
  }
  function visible(node) {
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
      opacity *= parseFloat(cs.opacity);
      if (/opacity\\(\\s*0(\\.0+)?%?\\s*\\)/.test(cs.filter || '')) return false;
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
    if (parseFloat(pcs.fontSize) < 4) return false;
    var color = parseRGBA(pcs.color);
    if (color && color.a < 0.05) return false;
    var fill = parseRGBA(pcs.getPropertyValue('-webkit-text-fill-color'));
    if (fill && fill.a < 0.05) return false;
    // SVG text is painted with its fill, not its colour.
    if (parent instanceof SVGElement && (pcs.fill === 'none' || (parseRGBA(pcs.fill) || { a: 1 }).a < 0.05)) return false;
    box = meet(box, { l: 0, t: 0, r: args.w, b: args.h });
    if (!box) return false;
    if (color && color.a >= 0.95) {
      var bg = behind(parent);
      if (bg !== 'unknown' && bg.r === color.r && bg.g === color.g && bg.b === color.b) return false;
    }
    var cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2;
    var points = [[cx, cy], [box.l + 1, box.t + 1], [box.r - 1, box.t + 1], [box.l + 1, box.b - 1], [box.r - 1, box.b - 1]];
    for (var p = 0; p < points.length; p++) {
      if (!covered(points[p][0], points[p][1], parent)) return true;
    }
    return false;
  }
  var out = nodes.map(function (node, i) { return args.only && args.only.indexOf(i) < 0 ? null : visible(node); });
  return { count: nodes.length, visible: out };
})`;

/** Centre of each text node's drawn box, or null when it has none. Used to hover and to aim clicks. */
const CENTRES = `(function () {
  var main = document.querySelector('main[data-board]');
  var walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, null);
  var out = [];
  var n;
  while ((n = walker.nextNode())) {
    if (!n.nodeValue.trim() || !n.parentElement || /^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) continue;
    var rr = document.createRange();
    rr.selectNodeContents(n);
    var r = rr.getBoundingClientRect();
    out.push(r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
  }
  return out;
})()`;

/** Focuses the nearest focusable ancestor of a text node (what a Tab press reaches), and says whether it did. */
const FOCUS = `(function (index) {
  var main = document.querySelector('main[data-board]');
  var walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, null);
  var n, i = 0, target = null;
  while ((n = walker.nextNode())) {
    if (!n.nodeValue.trim() || !n.parentElement || /^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) continue;
    if (i === index) { target = n.parentElement; break; }
    i += 1;
  }
  var el = target && target.closest('a[href],button,input,select,textarea,summary,[tabindex]');
  if (!el) return false;
  el.focus();
  return document.activeElement === el;
})`;

/** Controls a visitor can press: their centres on the drawn board. */
const CONTROLS = `(function () {
  var main = document.querySelector('main[data-board]');
  var list = Array.prototype.slice.call(main.querySelectorAll('input[type=checkbox],input[type=radio],label,summary,[role=tab],[role=button],button,details'));
  var out = [];
  list.forEach(function (el) {
    var r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  });
  return out;
})()`;

/** A text node is identified by its index in document order. The variants of one board share the same document, so indexes agree. */
function revealIds(board: ShareBoard): string[] {
  const ids = new Set<string>();
  for (const entry of Object.values(board.play)) {
    for (const action of entry.interactions ?? []) {
      if ((action.do === 'show' || action.do === 'hide' || action.do === 'toggle') && 'element' in action) ids.add(action.element);
    }
  }
  return [...ids];
}

/** The starting states, and the states with each value a press or a rule can set, one at a time. */
export function stateVariants(board: ShareBoard, states: ShareSnapshot['states']): Array<Array<{ id: string; start: string }>> {
  const base = states.map((s) => ({ ...s }));
  const out: Array<Array<{ id: string; start: string }>> = [base];
  const seen = new Set<string>();
  const add = (state: string, value: string) => {
    const key = `${state}=${value}`;
    if (seen.has(key) || !base.some((s) => s.id === state)) return;
    seen.add(key);
    out.push(base.map((s) => (s.id === state ? { id: s.id, start: value } : s)));
  };
  for (const entry of Object.values(board.play)) {
    if (entry.when) add(entry.when.state, entry.when.is);
    for (const action of entry.interactions ?? []) if (action.do === 'set') add(action.state, action.value);
  }
  return out.slice(0, 40);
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

async function openPage(context: BrowserContext, board: ShareBoard, css: string, states: Array<{ id: string; start: string }>): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: Math.max(1, Math.round(board.w)), height: Math.max(1, Math.round(board.h)) });
  await page.setContent(buildDocument(board, states, css), { waitUntil: 'load' });
  return page;
}

/** Checks one board in all its states and interactions. Returns, per text node, whether it was seen in any of them. */
async function seenTexts(context: BrowserContext, board: ShareBoard, css: string, states: ShareSnapshot['states']): Promise<{ count: number; seen: boolean[] }> {
  const variants = stateVariants(board, states);
  const reveal = revealIds(board);
  const args = { w: Math.round(board.w), h: Math.round(board.h), reveal, only: null as number[] | null };
  let count = -1;
  let seen: boolean[] = [];
  const merge = (visibleNow: Array<boolean | null>) => {
    if (seen.length === 0) seen = visibleNow.map((v) => v === true);
    else visibleNow.forEach((v, i) => { if (v === true) seen[i] = true; });
  };
  for (const variant of variants) {
    const page = await openPage(context, board, css, variant);
    try {
      const base = (await page.evaluate(`(${PROBE})(${JSON.stringify(args)})`)) as { count: number; visible: Array<boolean | null> };
      if (count === -1) count = base.count;
      else if (base.count !== count) throw new HiddenTextUnchecked();
      merge(base.visible);
      // A hover or a focus can show a text. Each candidate is tried on its own.
      const candidates = base.visible.map((v, i) => (v === false ? i : -1)).filter((i) => i >= 0);
      const centres = (await page.evaluate(CENTRES)) as Array<{ x: number; y: number } | null>;
      for (const i of candidates) {
        const c = centres[i];
        if (c) {
          await page.mouse.move(c.x, c.y);
          const hovered = (await page.evaluate(`(${PROBE})(${JSON.stringify({ ...args, only: [i] })})`)) as { visible: Array<boolean | null> };
          if (hovered.visible[i] === true) seen[i] = true;
          await page.mouse.move(0, 0);
        }
        if (seen[i]) continue;
        const focused = await page.evaluate(`(${FOCUS})(${i})`);
        if (focused) {
          const shown = (await page.evaluate(`(${PROBE})(${JSON.stringify({ ...args, only: [i] })})`)) as { visible: Array<boolean | null> };
          if (shown.visible[i] === true) seen[i] = true;
          await page.evaluate('document.activeElement && document.activeElement.blur()');
        }
      }
    } finally {
      await page.close();
    }
  }
  // A click on each control, from a fresh drawing of the starting state.
  const startPage = await openPage(context, board, css, variants[0]!);
  let controls: Array<{ x: number; y: number }> = [];
  try {
    controls = ((await startPage.evaluate(CONTROLS)) as Array<{ x: number; y: number }>).slice(0, CLICKS_PER_BOARD);
  } finally {
    await startPage.close();
  }
  for (const control of controls) {
    const page = await openPage(context, board, css, variants[0]!);
    try {
      await page.mouse.click(control.x, control.y);
      await page.waitForTimeout(30);
      const after = (await page.evaluate(`(${PROBE})(${JSON.stringify(args)})`)) as { count: number; visible: Array<boolean | null> };
      if (after.count === count) merge(after.visible);
    } finally {
      await page.close();
    }
  }
  return { count, seen };
}

/** Takes out the text nodes that no state and no interaction showed, and returns the board's new markup. */
async function cleanBoard(context: BrowserContext, board: ShareBoard, css: string, states: ShareSnapshot['states']): Promise<{ html: string; removed: number }> {
  const { count, seen } = await seenTexts(context, board, css, states);
  const page = await context.newPage();
  try {
    await page.setContent(`<!doctype html><html><body><main data-board="${board.id}">${board.html}</main></body></html>`, { waitUntil: 'load' });
    const result = (await page.evaluate(`(function (keep) {
      var main = document.querySelector('main[data-board]');
      var walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, null);
      var nodes = [];
      var n;
      while ((n = walker.nextNode())) {
        if (n.nodeValue.trim() && n.parentElement && !/^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) nodes.push(n);
      }
      if (nodes.length !== keep.length) return { mismatch: true, count: nodes.length };
      var removed = 0;
      nodes.forEach(function (node, i) { if (!keep[i]) { node.parentNode.removeChild(node); removed += 1; } });
      return { mismatch: false, html: main.innerHTML, removed: removed };
    })(${JSON.stringify(seen)})`)) as { mismatch: boolean; html?: string; removed?: number; count?: number };
    if (result.mismatch || count !== seen.length) throw new HiddenTextUnchecked();
    return { html: result.html!, removed: result.removed! };
  } finally {
    await page.close();
  }
}

/**
 * The copy with every unseen text taken out. Throws HiddenTextUnchecked when no browser can draw the boards, so the caller
 * makes no link. `removed` counts the texts taken out, for the owner's panel.
 */
export async function removeHiddenText(snapshot: ShareSnapshot): Promise<{ snapshot: ShareSnapshot; removed: number }> {
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    // No browser here (not installed, or it will not start): nothing can be checked, so nothing is shared.
    throw new HiddenTextUnchecked();
  }
  try {
    return await withTimeout(
      (async () => {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', (route) => route.abort());
        try {
          let removed = 0;
          const boards: ShareBoard[] = [];
          for (const board of snapshot.boards) {
            const cleaned = await cleanBoard(context, board, snapshot.css, snapshot.states);
            removed += cleaned.removed;
            boards.push({ ...board, html: cleaned.html });
          }
          return { snapshot: { ...snapshot, boards }, removed };
        } finally {
          await context.close();
        }
      })(),
    );
  } finally {
    await browser.close().catch(() => undefined);
  }
}
