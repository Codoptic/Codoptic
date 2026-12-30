/**
 * Rules for the print pages, checked on real fills. Static: every print line box sits on the 7 px baseline grid and
 * body text is at least 10.5 pt (14 px). Measured in Chromium: an inside page has content in its bottom third (the
 * running foot does not count), and a price list of four and of thirty items stays on its page.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { SCALES, SIZES } from '../scale';
import type { Layout } from '../types';
import { sampleContent } from './samples';

const PRINT = LAYOUTS.filter((l) => l.family === 'report' || l.family === 'price' || l.family === 'certificate');
const THEME = 'paper-serif';
const GRID = 7;
const BOTTOM_THIRD = 2 / 3;

function isElement(n: DesignNode): n is DesignElement {
  return 'tag' in n;
}

/** Ids of the content: elements with words, pictures, drawings or a colour block. The board itself is not counted. */
function leafIds(root: DesignElement): Set<string> {
  const out = new Set<string>();
  const walk = (e: DesignElement) => {
    const kids = e.children.filter(isElement);
    if (kids.length === 0 || e.tag === 'svg' || e.tag === 'img' || e.style.background) out.add(e.id);
    for (const c of kids) walk(c);
  };
  walk(root);
  out.delete(root.id);
  return out;
}

/** Ids inside the running foot, which sits at the bottom of every inside page and does not count as content. */
function footIds(root: DesignElement): Set<string> {
  const out = new Set<string>();
  const walk = (e: DesignElement, inFoot: boolean) => {
    const here = inFoot || e.id === 'foot';
    if (here) out.add(e.id);
    for (const c of e.children) if (isElement(c)) walk(c, here);
  };
  walk(root, false);
  return out;
}

describe('print rules: static', () => {
  it('every print line box is a multiple of the 7 px baseline grid', () => {
    for (const [role, rs] of Object.entries(SCALES.page)) {
      const minimum = rs.face === 'display' ? 1.12 : 1.32;
      const lh = rs.size * Math.max(rs.line, minimum);
      expect(Math.abs(lh - Math.round(lh / GRID) * GRID), `${role} line ${lh}px`).toBeLessThan(0.2);
    }
  });

  it('body text is at least 10.5 pt, which is 14 px', () => {
    expect(SCALES.page.body.size).toBeGreaterThanOrEqual(14);
  });

  it('every print layout fills with typical content', () => {
    for (const l of PRINT) {
      for (const size of l.sizes) {
        const r = fillLayout(l.id, { theme: THEME, size, content: sampleContent(l, 'typical', true, true) });
        expect(r.ok, `${l.id} ${size}`).toBe(true);
      }
    }
  });
});

describe('print rules: measured', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  async function measure(l: Layout, content: Record<string, unknown>, size = l.defaultSize) {
    const r = fillLayout(l.id, { theme: THEME, size, content });
    if (!r.ok) throw new Error(r.errors.join(' | '));
    const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
    const design: Design = { ...newDesign('rules', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
    const drawn = await drawBoard(design, 'board', { browser });
    const leaves = leafIds(r.root);
    const foot = footIds(r.root);
    const boxes = Object.entries(drawn.boxes.boxes).filter(([id]) => leaves.has(id));
    const body = boxes.filter(([id]) => !foot.has(id));
    return { r, boxes, body };
  }

  for (const l of PRINT.filter((x) => x.id !== 'report-cover' && x.id !== 'certificate-award' && x.id !== 'certificate-classic')) {
    it(`${l.id}: content reaches the bottom third of the page`, async () => {
      const { r, body } = await measure(l, sampleContent(l, 'typical', true, true));
      expect(body.length, 'measured boxes').toBeGreaterThan(0);
      const lowest = Math.max(...body.map(([, b]) => b.y + b.h));
      expect(lowest / r.h, `${l.id} ends at ${(100 * lowest / r.h).toFixed(0)}%`).toBeGreaterThanOrEqual(BOTTOM_THIRD);
    }, 60000);
  }

  const priceList = LAYOUTS.find((l) => l.id === 'price-list')!;
  const rowsOf = (n: number) => ({
    columns: ['Item', 'Price'],
    rows: Array.from({ length: n }, (_, i) => [`Item ${i + 1}`, `$${i + 4}.00`]),
  });
  for (const n of [4, 30]) {
    it(`price-list with ${n} items stays on the page and fills it`, async () => {
      const content = { kicker: 'Season menu', title: 'Prices for the season', rows: rowsOf(n) };
      const { r, boxes, body } = await measure(priceList, content);
      const x1 = Math.max(...boxes.map(([, b]) => b.x + b.w));
      const y1 = Math.max(...boxes.map(([, b]) => b.y + b.h));
      expect(y1, 'bottom of the last row').toBeLessThanOrEqual(r.h - SIZES.page.margin / 2);
      expect(x1, 'right edge').toBeLessThanOrEqual(r.w);
      expect(Math.max(...body.map(([, b]) => b.y + b.h)) / r.h).toBeGreaterThanOrEqual(BOTTOM_THIRD);
    }, 60000);
  }
});
