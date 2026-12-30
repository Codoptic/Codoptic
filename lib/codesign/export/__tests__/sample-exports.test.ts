import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, openBrowser } from '../../look/draw';
import { buildSample } from '../../samples/build';
import { SAMPLES } from '../../samples';
import { exportBoardImage } from '../raster';
import { exportPdf } from '../pdf';
import { exportPptx } from '../pptx';
import { designZip, designFromZip } from '../design';
import { designHtml } from '../html';

/**
 * Writes every export of each sample to the folder named by CODESIGN_SAMPLE_OUT, so a person can open and look at them.
 * Without that variable the test is skipped: nothing is written to disk.
 */
const OUT = process.env.CODESIGN_SAMPLE_OUT;

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

describe.skipIf(!OUT)('sample exports', () => {
  for (const sample of SAMPLES) {
    it(`${sample.id}: writes PNG, JPEG, PDF, HTML, ZIP and PowerPoint, and opens the ZIP again`, async () => {
      const { design } = buildSample(sample);
      const dir = path.join(OUT!, sample.id, 'exports');
      await mkdir(dir, { recursive: true });
      const ids = design.boards.map((b) => b.id);
      for (const id of ids) {
        await writeFile(path.join(dir, `${id}.png`), await exportBoardImage(design, id, { format: 'png', scale: 1, browser }));
      }
      await writeFile(path.join(dir, `${ids[0]}@2x.png`), await exportBoardImage(design, ids[0]!, { format: 'png', scale: 2, browser }));
      await writeFile(path.join(dir, `${ids[0]}@3x.png`), await exportBoardImage(design, ids[0]!, { format: 'png', scale: 3, browser }));
      await writeFile(path.join(dir, `${ids[0]}-clear.png`), await exportBoardImage(design, ids[0]!, { format: 'png', scale: 1, transparent: true, browser }));
      await writeFile(path.join(dir, `${ids[0]}.jpg`), await exportBoardImage(design, ids[0]!, { format: 'jpeg', scale: 1, browser }));
      for (const f of await exportPdf(design, ids, { browser })) await writeFile(path.join(dir, f.name), f.bytes);
      await writeFile(path.join(dir, 'index.html'), designHtml(design, ids, { paged: true }));
      const zip = await designZip(design, {});
      await writeFile(path.join(dir, `${sample.id}.zip`), zip);
      expect(designFromZip(zip).boards.length).toBe(ids.length);
      const { bytes, report } = await exportPptx(design, ids, { browser });
      await writeFile(path.join(dir, `${sample.id}.pptx`), bytes);
      await writeFile(path.join(dir, 'pptx-report.json'), JSON.stringify(report, null, 2));
      console.log(`${sample.id}: pptx ${report.slides} slides, ${report.textBoxes} text boxes, ${report.shapes} shapes, pictures: ${report.pictures.map((p) => `${p.element} (${p.reason})`).join('; ') || 'none'}`);
    }, 300_000);
  }
});
