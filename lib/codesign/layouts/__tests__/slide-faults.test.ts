/**
 * Measured slide faults in every theme: the words of a slide must not run over a line or a picture (overlap), past the edge
 * of their card (clipped), or out of the slide (outside). Each layout is drawn in Chromium with short, typical and limit
 * content, and the shared checks read the boxes it measured.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import { sampleContent, type Variant } from './samples';

const LAYOUT_IDS = ['slide-dark-metric', 'slide-wall-facts'];
const VARIANTS: Variant[] = ['short', 'typical', 'limit'];
const FAULT_RULES = new Set(['overlap', 'clipped', 'outside', 'overflow', 'covered']);

describe('slide faults, measured in every theme', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const id of LAYOUT_IDS) {
    for (const theme of THEMES) {
      for (const variant of VARIANTS) {
        it(`${id} in ${theme.id} with ${variant} content has no words over a line or outside their card`, async () => {
          const l = findLayout(id)!;
          const r = fillLayout(l.id, { theme: theme.id, size: l.defaultSize, content: sampleContent(l, variant, true, true) });
          if (!r.ok) throw new Error(r.errors.join(' | '));
          const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
          const design: Design = { ...newDesign('faults', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
          const drawn = await drawBoard(design, 'board', { browser });
          const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } })
            .filter((f) => f.level === 'fault' && FAULT_RULES.has(f.rule));
          expect(faults.map((f) => `${f.rule}: ${f.text}`)).toEqual([]);
        }, 60_000);
      }
    }
  }
});
