/**
 * Draws one board in a headless browser and measures every element that is shown. The core's preview reports only a few
 * boxes, so this step measures the rest itself: the box, the scroll size, the lines, the type size and colour, and the
 * family that was actually drawn. It reads the preview document the core writes and changes nothing in it.
 */
import { chromium, type Browser, type Page, type PageScreenshotOptions } from 'playwright';
import type { BoardBoxes, Design } from '../types';
import { previewDocument, type PreviewOptions } from '../preview';
import { loadDesignPictures, missingPicturesOf } from './pictures-of';

/** A fluid board is drawn in a viewport this tall; its picture is cut to the content height. */
export const FLUID_VIEWPORT_H = 2400;

export interface DrawOptions extends PreviewOptions {
  /** A browser to reuse. Without one, a browser is opened for this call and closed after it. */
  browser?: Browser;
  /** Also return a PNG of the board, for a model that can see pictures. */
  picture?: boolean;
}

export interface DrawResult {
  boxes: BoardBoxes;
  /** The board as a PNG. A fluid board is cut to its content height. */
  png?: Buffer;
  /** The height of the drawn content, in CSS px. */
  height: number;
  /** Text element id -> ids of the elements the browser draws on top of its words (its own hit test). */
  covers: Record<string, string[]>;
  /** Pictures this board uses that could not be read from the store. They are not drawn in their place. */
  missingPictures: string[];
}

/**
 * Text is measured with fractional glyph advances, as on the Mac. Linux Chromium otherwise rounds each advance to a whole pixel
 * (9.6 px became 10 px at 16 px), so the same words wrapped differently there (Linux, 31 Dec 2026).
 */
const LAUNCH = { headless: true, args: ['--font-render-hinting=none'] };

/** Headless Chromium. Playwright's own build first; the installed Chrome when that is missing. */
export async function openBrowser(): Promise<Browser> {
  try {
    return await chromium.launch(LAUNCH);
  } catch {
    return chromium.launch({ ...LAUNCH, channel: 'chrome' });
  }
}

export async function closeBrowser(browser: Browser | undefined): Promise<void> {
  await browser?.close();
}

const PICTURE_TRIES = 3;

/**
 * A picture of an open page or of one element on it. On a busy machine the browser at times answers "Unable to capture screenshot" for a
 * page that is fine, and the next try works, so that one fault is tried again. Any other fault is passed on at once.
 */
export async function takePicture(target: { screenshot(options: PageScreenshotOptions): Promise<Buffer> }, options: PageScreenshotOptions, pauseMs = 250): Promise<Buffer> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await target.screenshot(options);
    } catch (error) {
      if (tries >= PICTURE_TRIES || !/Unable to capture screenshot/i.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs * tries));
    }
  }
}

/** Waits until the fonts and pictures of the open page have loaded, so measuring and drawing see the final layout. */
export async function settlePage(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images).map((img) => (img.complete ? null : new Promise((done) => { img.onload = img.onerror = done; }))));
  });
}

export async function drawBoard(design: Design, boardId: string, options: DrawOptions = {}): Promise<DrawResult> {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  // The design's own pictures come from the store here, so no caller has to pass them. Explicit assets win.
  const pictures = await loadDesignPictures(design);
  const assets = { ...pictures.urls, ...(options.assets ?? {}) };
  const missingPictures = missingPicturesOf(design, boardId, pictures.failed);
  const owned = options.browser ? undefined : await openBrowser();
  const browser = options.browser ?? owned!;
  try {
    const page = await browser.newPage({ viewport: { width: Math.round(board.w), height: board.fluid ? FLUID_VIEWPORT_H : Math.round(board.h) }, deviceScaleFactor: 1 });
    try {
      const html = previewDocument(design, boardId, { assets });
      await page.setContent(html, { waitUntil: 'load' });
      // Fonts and pictures load after the page does; measuring before they arrive gives the wrong widths and grey boxes.
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images).map((img) => (img.complete ? null : new Promise((done) => { img.onload = img.onerror = done; }))));
      });
      const measured = (await page.evaluate(MEASURE_IN_PAGE)) as BoardBoxes['boxes'];
      const boxes: BoardBoxes = { board: boardId, revision: design.revision, boxes: measured };
      const height = await page.evaluate(() => Math.ceil(document.querySelector('main')?.getBoundingClientRect().height ?? 0));
      const cut = board.fluid ? Math.max(1, Math.min(height, FLUID_VIEWPORT_H)) : Math.round(board.h);
      const covers = (await page.evaluate(COVER_IN_PAGE)) as Record<string, string[]>;
      const png = options.picture ? await takePicture(page, { type: 'png', clip: { x: 0, y: 0, width: Math.round(board.w), height: cut } }) : undefined;
      return { boxes, png, height, covers, missingPictures };
    } finally {
      await page.close();
    }
  } finally {
    await owned?.close();
  }
}

/**
 * Runs inside the page: for each element with words of its own, asks the browser what is drawn over five points of its box.
 * An element stacked above it (not its parent or child) covers its words. Written as text, like MEASURE_IN_PAGE.
 */
export const COVER_IN_PAGE = `(() => {
  const main = document.querySelector('main') || document.querySelector('section[data-board]');
  if (!main) return {};
  const out = {};
  for (const el of main.querySelectorAll('[data-cid]')) {
    // The words' own line boxes, not the element's box: a box wider than its words must not count as covered.
    const rects = [];
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width >= 1 && r.height >= 1) rects.push(r);
    }
    if (rects.length === 0) continue;
    const i = 2;
    const points = [];
    for (const r of rects) points.push([r.left + r.width / 2, r.top + r.height / 2], [r.left + i, r.top + i], [r.right - i, r.top + i], [r.left + i, r.bottom - i], [r.right - i, r.bottom - i]);
    const id = el.getAttribute('data-cid');
    for (const [x, y] of points) {
      const stack = document.elementsFromPoint(x, y);
      const at = stack.indexOf(el);
      if (at < 0) continue;
      for (const above of stack.slice(0, at)) {
        const cid = above.getAttribute && above.getAttribute('data-cid');
        if (!cid || above.contains(el) || el.contains(above)) continue;
        out[id] = out[id] || [];
        if (!out[id].includes(cid)) out[id].push(cid);
      }
    }
  }
  return out;
})()`;

/**
 * Runs inside the page. Written as one function so it can be sent as text. A family that is not installed is reported as the
 * system fallback, so a font check can tell a missing font from a drawn one.
 */
export const MEASURE_IN_PAGE = `(() => {
  const main = document.querySelector('main') || document.querySelector('section[data-board]');
  if (!main) return {};
  const origin = main.getBoundingClientRect();
  const canvas = document.createElement('canvas').getContext('2d');
  const drawnFamily = (family, size) => {
    if (!family || !canvas) return family;
    const first = family.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
    if (!first) return family;
    const width = (name, generic) => {
      canvas.font = size + 'px ' + name + ', ' + generic;
      return canvas.measureText('Mmlliwgy0123 Codesign').width;
    };
    // An installed family draws the same whichever generic follows it. A missing one falls back to the generic, so the two differ.
    const serif = width('"' + first + '"', 'serif');
    const sans = width('"' + first + '"', 'sans-serif');
    return Math.abs(serif - sans) < 0.01 ? family : 'system fallback';
  };
  const out = {};
  for (const e of main.querySelectorAll('[data-cid]')) {
    if (e.getClientRects().length === 0) continue;
    const cs = getComputedStyle(e);
    if (cs.display === 'none') continue;
    const r = e.getBoundingClientRect();
    const size = parseFloat(cs.fontSize) || 0;
    const range = document.createRange();
    range.selectNodeContents(e);
    const tops = new Set();
    for (const rr of range.getClientRects()) if (rr.height > 0) tops.add(Math.round(rr.top));
    // A word whose letters land on two lines is broken mid-word ("Openin" / "g hours"). A whole word moved to the next line stays on one.
    const broken = [];
    // Each word's line (its top edge), so the words on the last line can be counted.
    const wordTops = [];
    for (const node of e.childNodes) {
      if (node.nodeType !== 3) continue;
      for (const m of node.data.matchAll(/\\S+/g)) {
        const wr = document.createRange();
        wr.setStart(node, m.index);
        wr.setEnd(node, m.index + m[0].length);
        const tops = [];
        for (const q of wr.getClientRects()) if (q.height > 0) tops.push(q.top);
        if (tops.length) wordTops.push({ word: m[0], top: Math.min(...tops) });
        if (tops.length && Math.max(...tops) - Math.min(...tops) > size * 0.5) broken.push(m[0]);
      }
    }
    // The nearest card behind the words (an ancestor with its own background, below the board root), and how far the words run past its edge.
    const lines = [];
    for (const n of e.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width >= 1 && r.height >= 1) lines.push(r);
    }
    let card = e.parentElement;
    while (card && card !== main && !(card.hasAttribute('data-cid') && card.parentElement !== main && getComputedStyle(card).backgroundColor !== 'rgba(0, 0, 0, 0)')) card = card.parentElement;
    let spill = 0;
    if (card && card !== main && lines.length) {
      const cr = card.getBoundingClientRect();
      for (const r of lines) spill = Math.max(spill, r.bottom - cr.bottom, cr.top - r.top, r.right - cr.right, cr.left - r.left);
    }
    const lastTop = wordTops.length ? Math.max(...wordTops.map((w) => w.top)) : 0;
    const lastWords = wordTops.filter((w) => Math.abs(w.top - lastTop) < 2).length;
    out[e.dataset.cid] = {
      x: r.left - origin.left,
      y: r.top - origin.top,
      w: r.width,
      h: r.height,
      scrollW: e.scrollWidth,
      scrollH: e.scrollHeight,
      lines: tops.size,
      broken,
      lastWords,
      card: card && card !== main && card.hasAttribute('data-cid') ? card.getAttribute('data-cid') : undefined,
      spill: Math.round(Math.max(0, spill) * 10) / 10,
      font: drawnFamily(cs.fontFamily, size),
      size,
      colour: cs.color,
    };
  }
  return out;
})()`;
