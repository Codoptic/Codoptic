/**
 * Draws one board in a headless browser and measures every element that is shown. The core's preview reports only a few
 * boxes, so this step measures the rest itself: the box, the scroll size, the lines, the type size and colour, and the
 * family that was actually drawn. It reads the preview document the core writes and changes nothing in it.
 */
import { chromium, type Browser, type Page } from 'playwright';
import type { BoardBoxes, Design } from '../types';
import { previewDocument, type PreviewOptions } from '../preview';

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
}

/** Headless Chromium. Playwright's own build first; the installed Chrome when that is missing. */
export async function openBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return chromium.launch({ headless: true, channel: 'chrome' });
  }
}

export async function closeBrowser(browser: Browser | undefined): Promise<void> {
  await browser?.close();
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
  const owned = options.browser ? undefined : await openBrowser();
  const browser = options.browser ?? owned!;
  try {
    const page = await browser.newPage({ viewport: { width: Math.round(board.w), height: board.fluid ? FLUID_VIEWPORT_H : Math.round(board.h) }, deviceScaleFactor: 1 });
    try {
      const html = previewDocument(design, boardId, { assets: options.assets });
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
      const png = options.picture ? await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: Math.round(board.w), height: cut } }) : undefined;
      return { boxes, png, height };
    } finally {
      await page.close();
    }
  } finally {
    await owned?.close();
  }
}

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
    out[e.dataset.cid] = {
      x: r.left - origin.left,
      y: r.top - origin.top,
      w: r.width,
      h: r.height,
      scrollW: e.scrollWidth,
      scrollH: e.scrollHeight,
      lines: tops.size,
      font: drawnFamily(cs.fontFamily, size),
      size,
      colour: cs.color,
    };
  }
  return out;
})()`;
