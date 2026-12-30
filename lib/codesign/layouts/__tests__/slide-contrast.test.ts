/**
 * Every slide layout in every theme, drawn in Chromium with its sample words: no text may fall under its contrast limit
 * (4.5:1, or 3:1 for text of 24 px and more). A layout that sets accent text must pick a colour that reads on its own ground.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { checkDesign } from '../../checks';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import { sampleContent } from './samples';

const SLIDES = LAYOUTS.filter((l) => l.family === 'slide');

describe('slide text contrast in every theme', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const theme of THEMES) {
    it(`${theme.id}: every slide layout reads`, async () => {
      const failures: string[] = [];
      for (const l of SLIDES) {
        const r = fillLayout(l.id, { theme: theme.id, size: l.defaultSize, content: sampleContent(l, 'typical', true, true) });
        if (!r.ok) throw new Error(`${l.id} in ${theme.id}: ${r.errors.join(' | ')}`);
        const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
        const design: Design = { ...newDesign('contrast', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
        const drawn = await drawBoard(design, 'board', { browser });
        const faults = checkDesign({ design, measured: [drawn.boxes] }).filter((f) => f.rule === 'contrast' && f.level === 'fault');
        for (const f of faults) failures.push(`${l.id} · ${f.element ?? '-'}: ${f.text}`);
      }
      expect(failures).toEqual([]);
    }, 300_000);
  }
});
