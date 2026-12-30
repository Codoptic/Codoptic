/**
 * PDF from boards, with real text. Boards of one size share a PDF with one page each; boards of other sizes get their own PDF,
 * so every page is the size of its board.
 */
import type { Browser } from 'playwright';
import { FLUID_VIEWPORT_H, closeBrowser, openBrowser, settlePage } from '../look/draw';
import type { Design } from '../types';
import { designHtml } from './html';
import { loadDesignPictures } from '../look/pictures-of';

export interface PdfFile {
  name: string;
  boardIds: string[];
  bytes: Buffer;
}

export interface PdfOptions {
  assets?: Record<string, string>;
  browser?: Browser;
}

export async function exportPdf(design: Design, boardIds: string[], options: PdfOptions = {}): Promise<PdfFile[]> {
  // The design's own pictures are read from the store when the caller passes none.
  const assets = options.assets ?? (await loadDesignPictures(design)).urls;
  const groups = new Map<string, { w: number; h: number; ids: string[] }>();
  for (const id of boardIds) {
    const board = design.boards.find((b) => b.id === id);
    if (!board) throw new Error(`There is no board "${id}".`);
    const key = `${board.w}x${board.h}`;
    const group = groups.get(key) ?? { w: board.w, h: board.fluid ? FLUID_VIEWPORT_H : board.h, ids: [] };
    group.ids.push(id);
    groups.set(key, group);
  }
  const owned = options.browser ? undefined : await openBrowser();
  const browser = options.browser ?? owned!;
  try {
    const files: PdfFile[] = [];
    for (const [index, group] of [...groups.values()].entries()) {
      const page = await browser.newPage({ viewport: { width: group.w, height: group.h } });
      try {
        await page.setContent(designHtml(design, group.ids, { assets, paged: true }), { waitUntil: 'load' });
        await settlePage(page);
        const bytes = await page.pdf({ width: `${group.w}px`, height: `${group.h}px`, printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' }, preferCSSPageSize: false });
        const suffix = groups.size > 1 ? ` (${group.w}x${group.h}, ${index + 1})` : '';
        files.push({ name: `${design.title}${suffix}.pdf`, boardIds: group.ids, bytes: Buffer.from(bytes) });
      } finally {
        await page.close();
      }
    }
    return files;
  } finally {
    await closeBrowser(owned);
  }
}
