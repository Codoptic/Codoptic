/**
 * The deck check reports a table that runs past the bottom or the right edge of its slide. LibreOffice drops words that fall
 * off the page, so the check also looks for each table cell's words in what was drawn.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import PptxGenJS from 'pptxgenjs';
import { checkDrawnFile } from '../drawnCheck';
import { SOFFICE_CANDIDATES } from '../../../documents/render';

const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));  // LibreOffice is missing on Linux: these run on the Mac only.

async function deckWithTable(opts: { y: number; colW: number[]; rows: number; rowH?: number }): Promise<Uint8Array> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'WIDE', width: 13.333, height: 7.5 });
  pptx.layout = 'WIDE';
  const slide = pptx.addSlide();
  slide.addText('Invented schedule', { x: 0.5, y: 0.3, w: 12, h: 0.8, fontSize: 28, fontFace: 'Arial' });
  const body = Array.from({ length: opts.rows }, (_, i) => [{ text: `Invented row ${i + 1}` }, { text: `Crew ${i + 1}` }]);
  slide.addTable([[{ text: 'Task' }, { text: 'Owner' }], ...body], { x: 0.5, y: opts.y, colW: opts.colW, rowH: opts.rowH ?? 0.5, fontSize: 14, fontFace: 'Arial' });
  return new Uint8Array((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
}

describe('the deck check and a table on its slide', () => {
  it.skipIf(!HAS_SOFFICE)('reports rows that run past the bottom edge', async () => {
    // Starts at 1.5 in with eleven rows of 0.6 in: the last rows end at 8.1 in, below the 7.5 in slide.
    const issues = await checkDrawnFile(await deckWithTable({ y: 1.5, colW: [6, 4], rows: 10, rowH: 0.6 }), 'bottom.pptx');
    expect(issues.some((i) => i.kind === 'off-page' && /table/.test(i.detail))).toBe(true);
  }, 120_000);

  it.skipIf(!HAS_SOFFICE)('reports a table that runs past the right edge', async () => {
    const issues = await checkDrawnFile(await deckWithTable({ y: 1.5, colW: [9, 6], rows: 3 }), 'right.pptx');
    expect(issues.some((i) => i.kind === 'off-page' && /table/.test(i.detail))).toBe(true);
  }, 120_000);

  it.skipIf(!HAS_SOFFICE)('does not fail a table whose words the PDF cannot read back, such as Han characters', async () => {
    const pptx = new PptxGenJS();
    pptx.defineLayout({ name: 'WIDE', width: 13.333, height: 7.5 });
    pptx.layout = 'WIDE';
    const slide = pptx.addSlide();
    slide.addTable([[{ text: 'Supplier' }, { text: 'Trade' }], [{ text: '林 建設' }, { text: 'Paths' }]], { x: 0.5, y: 1.5, colW: [6, 4], rowH: 0.5, fontSize: 14, fontFace: 'Arial' });
    const bytes = new Uint8Array((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
    expect(await checkDrawnFile(bytes, 'han.pptx')).toEqual([]);
  }, 120_000);

  it.skipIf(!HAS_SOFFICE)('passes a table that fits on its slide', async () => {
    const issues = await checkDrawnFile(await deckWithTable({ y: 1.5, colW: [6, 4], rows: 4 }), 'fits.pptx');
    expect(issues).toEqual([]);
  }, 120_000);

  it('says plainly that LibreOffice is not installed when it cannot be run', async () => {
    // An empty PATH: no soffice can be started, here or on the Mac, so the message is checked everywhere.
    const empty = await mkdtemp(path.join(os.tmpdir(), 'no-soffice-'));
    const before = process.env.PATH;
    process.env.PATH = empty;
    try {
      await expect(checkDrawnFile(await deckWithTable({ y: 1.5, colW: [6, 4], rows: 2 }), 'missing.pptx')).rejects.toThrow('LibreOffice is not installed, so the look of the file could not be checked');
    } finally {
      process.env.PATH = before;
      await rm(empty, { recursive: true, force: true });
    }
  }, 60_000);
});
