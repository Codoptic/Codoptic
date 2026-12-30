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

const LAYOUT_IDS = ['slide-dark-metric', 'slide-wall-facts', 'slide-giant-word', 'slide-before-after', 'slide-cover-bleed'];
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

  it('keeps the words of a full before-and-after slide, and of a cover with no footer, off the foot of the slide', async () => {
    const items = ['14 paying farms deployed across key regions', '$2.4M seed capital successfully raised', 'High retention and proven grower returns', 'Three field trials running this season'];
    const cases = [
      { id: 'slide-before-after', content: { before_label: 'Past', before_head: 'Where we started', before_items: items, after_label: 'Traction', after_head: 'Growing momentum in commercial orchards', after_items: items } },
      { id: 'slide-cover-bleed', content: { kicker: 'Brightwell Labs', title: 'See beneath the surface.', subtitle: 'Continuous multi-depth soil intelligence for modern orchards.' } },
    ];
    for (const theme of THEMES) {
      for (const { id, content } of cases) {
        const r = fillLayout(id, { theme: theme.id, size: 'slide', content });
        if (!r.ok) throw new Error(r.errors.join(' | '));
        const board: Board = { id: 'board', name: id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
        const design: Design = { ...newDesign('foot', id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
        const drawn = await drawBoard(design, 'board', { browser });
        const found = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f) => f.rule === 'edge' || FAULT_RULES.has(f.rule));
        expect(found.map((f) => `${theme.id} ${id} ${f.rule}: ${f.text}`)).toEqual([]);
      }
    }
  }, 120_000);
});
