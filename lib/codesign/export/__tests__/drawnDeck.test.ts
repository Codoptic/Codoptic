import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { buildSample } from '../../samples/build';
import { deck } from '../../samples/deck';
import { closeBrowser, openBrowser } from '../../look/draw';
import { exportPptx } from '../pptx';
import { checkDrawnFile } from '../drawnCheck';
import { SOFFICE_CANDIDATES } from '../../../documents/render';

const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));  // LibreOffice is missing on Linux: these run on the Mac only.

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

describe('the drawn sample deck', () => {
  it.skipIf(!HAS_SOFFICE)('has no overlapping words or words off the page once LibreOffice draws it', async () => {
    const { design } = buildSample(deck);
    const boardIds = design.boards.map((b) => b.id);
    const { bytes } = await exportPptx(design, boardIds, { browser });
    const issues = await checkDrawnFile(new Uint8Array(bytes), 'deck.pptx');
    expect(issues).toEqual([]);
  }, 180_000);
});
