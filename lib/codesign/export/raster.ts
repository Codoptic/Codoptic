/** One board as a PNG or JPEG at 1, 2 or 3 times its size, drawn in the headless browser from the offline document. */
import type { Browser } from 'playwright';
import { FLUID_VIEWPORT_H, openBrowser, closeBrowser, settlePage, takePicture } from '../look/draw';
import type { Design } from '../types';
import { designHtml } from './html';
import { loadDesignPictures } from '../look/pictures-of';

export interface RasterOptions {
  format: 'png' | 'jpeg';
  /** 1, 2 or 3 times the board's size in CSS px. */
  scale?: number;
  /** PNG only: no background behind the board, so the picture keeps its alpha channel where nothing is painted. */
  transparent?: boolean;
  assets?: Record<string, string>;
  browser?: Browser;
}

export async function exportBoardImage(design: Design, boardId: string, options: RasterOptions): Promise<Buffer> {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`There is no board "${boardId}".`);
  const scale = Math.min(3, Math.max(1, Math.round(options.scale ?? 1)));
  // The design's own pictures are read from the store when the caller passes none.
  const assets = options.assets ?? (await loadDesignPictures(design)).urls;
  const owned = options.browser ? undefined : await openBrowser();
  const browser = options.browser ?? owned!;
  try {
    const page = await browser.newPage({ viewport: { width: Math.round(board.w), height: board.fluid ? FLUID_VIEWPORT_H : Math.round(board.h) }, deviceScaleFactor: scale });
    try {
      await page.setContent(designHtml(design, [boardId], { assets, clearBackground: options.transparent === true }), { waitUntil: 'load' });
      await settlePage(page);
      const height = board.fluid
        ? Math.max(1, Math.min(FLUID_VIEWPORT_H, await page.evaluate(() => Math.ceil(document.querySelector('section')?.getBoundingClientRect().height ?? 0))))
        : Math.round(board.h);
      const clip = { x: 0, y: 0, width: Math.round(board.w), height };
      if (options.format === 'jpeg') return await takePicture(page, { type: 'jpeg', quality: 92, clip });
      return await takePicture(page, { type: 'png', clip, omitBackground: options.transparent === true });
    } finally {
      await page.close();
    }
  } finally {
    await closeBrowser(owned);
  }
}
