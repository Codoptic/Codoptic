/**
 * Empty page: a board drawn with its least content must not leave one band of empty height larger than its kind allows.
 * Every layout drawn with its least content in four themes must leave no band of empty height larger than its kind allows.
 * The faults the rule must catch are proved on fixed geometry in empty-page-faults.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, Finding } from '../../types';
import { LAYOUTS, findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { SizeKey } from '../types';
import { sampleContent } from './samples';

async function drawLeast(id: string, size: SizeKey, theme: string, browser: Browser | undefined) {
  const l = findLayout(id)!;
  const r = fillLayout(l.id, { theme, size, content: sampleContent(l, 'short', false, false) });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const design: Design = { ...newDesign('empty-page', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
  const drawn = await drawBoard(design, 'board', { browser });
  return checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f: Finding) => f.rule === 'empty-page');
}

describe('empty page: every layout with least content, in four themes', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  const themes = THEMES.filter((_, i) => i % 6 === 0);
  for (const l of LAYOUTS) {
    for (const size of l.sizes) {
      for (const theme of themes) {
        it(`${l.id} at ${size} in ${theme.id} leaves no empty band`, async () => {
          const found = await drawLeast(l.id, size, theme.id, browser);
          expect(found.map((f) => f.text)).toEqual([]);
        }, 60_000);
      }
    }
  }
});
