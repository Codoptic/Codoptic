import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { buildSample } from '../build';
import { SAMPLES } from '../index';

/**
 * Where the pictures and findings of each sample are left for a person to look at: the folder named by
 * CODESIGN_SAMPLE_OUT. Without that variable nothing is written; the samples are still drawn and checked.
 */
const OUT = process.env.CODESIGN_SAMPLE_OUT;

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

describe('hand-written samples', () => {
  for (const sample of SAMPLES) {
    it(`${sample.id}: reads, draws and checks every board, and leaves pictures and findings to look at`, async () => {
      const { design, dropped } = buildSample(sample);
      expect(dropped).toEqual([]);
      const dir = OUT ? path.join(OUT, sample.id) : undefined;
      if (dir) await mkdir(dir, { recursive: true });
      const measured = [];
      const covers: Record<string, Record<string, string[]>> = {};
      for (const board of design.boards) {
        const { boxes, png, covers: drawnCovers } = await drawBoard(design, board.id, { browser, picture: true });
        measured.push(boxes);
        covers[board.id] = drawnCovers;
        if (png && dir) await writeFile(path.join(dir, `${board.id}-${board.name.toLowerCase().replace(/\W+/g, '-')}.png`), png);
      }
      const findings = checkDesign({ design, measured, covers });
      if (dir) await writeFile(path.join(dir, 'findings.json'), JSON.stringify(findings, null, 2));
      console.log(`${sample.id}: ${findings.filter((f) => f.level === 'fault').length} faults, ${findings.filter((f) => f.level === 'advice').length} advice`);
      for (const f of findings) console.log(`  ${f.level} ${f.rule} ${f.board}/${f.element ?? '-'}: ${f.text}`);
    }, 120_000);
  }
});
