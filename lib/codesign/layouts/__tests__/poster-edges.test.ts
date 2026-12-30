/**
 * The measured checker for posters and social boards. First, fixtures show it catches each fault: words touching the top
 * edge, words cut off above the board, words against the left edge, small body text, overlapping words and a large empty
 * band. Then every poster and social layout is drawn in Chromium at each size and length, and must have no finding.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, BoardBoxes, Design, DesignElement } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { SIZES } from '../scale';
import type { Layout, SizeKey } from '../types';
import { sampleContent } from './samples';
import { edgeFindings } from './edges';

const THEME = 'paper-serif';
const VARIANTS = ['short', 'typical', 'limit'] as const;
const LAYOUTS_HERE = LAYOUTS.filter((l) => l.family === 'poster' || l.family === 'social');

/** Body text minimum in px: a poster's is height / 45, a social post's is 28 px. */
function minBody(size: SizeKey): number {
  const s = SIZES[size];
  return s.kind === 'poster' ? s.h / 45 : 28;
}

const el = (id: string, text: string | null, style: Record<string, string> = {}, children: DesignElement['children'] = []): DesignElement => ({
  id,
  tag: 'div',
  style,
  children: text === null ? children : [{ text }],
});

const board = { w: 1080, h: 1350 };
const frame = (children: DesignElement[]): DesignElement => el('root', null, {}, children);
const box = (x: number, y: number, w: number, h: number, size = 40, scrollH = h) => ({ x, y, w, h, size, scrollW: w, scrollH });
const OPTS = { margin: 72, minBody: 28 };

describe('measured edge checker: each fault is caught on a fixture', () => {
  it('flags words that touch the top edge with no margin', () => {
    const root = frame([el('title', 'Lanterns on the river')]);
    const found = edgeFindings(root, { title: box(72, 0, 900, 80) }, board, OPTS);
    expect(found.map((f) => f.kind)).toContain('margin');
  });

  it('flags a first line that runs above the board', () => {
    const root = frame([el('title', 'Lanterns on the river')]);
    const found = edgeFindings(root, { title: box(72, -34, 900, 80) }, board, OPTS);
    expect(found.map((f) => f.kind)).toContain('cut');
  });

  it('flags words set against the left edge', () => {
    const root = frame([el('title', 'Buy a pass')]);
    const found = edgeFindings(root, { title: box(2, 300, 500, 80) }, board, OPTS);
    expect(found.find((f) => f.kind === 'margin')?.text).toMatch(/2 px from the left edge; the margin is 72 px/);
  });

  it('flags small body text, but not capitals', () => {
    const root = frame([el('body', 'Ends 31 March'), el('label', 'Sale', { 'text-transform': 'uppercase' })]);
    const found = edgeFindings(root, { body: box(72, 400, 500, 30, 20), label: box(72, 200, 200, 20, 16) }, board, OPTS);
    expect(found.filter((f) => f.kind === 'small').map((f) => f.ids[0])).toEqual(['body']);
  });

  it('flags two words that overlap', () => {
    const root = frame([el('a', 'Sale'), el('b', 'Ends soon')]);
    const found = edgeFindings(root, { a: box(100, 300, 400, 80), b: box(120, 320, 400, 80) }, board, OPTS);
    expect(found.some((f) => f.kind === 'overlap')).toBe(true);
  });

  it('flags a band of more than 30% of the height with no words or pictures', () => {
    const root = frame([el('top', 'Title'), el('bottom', 'Details')]);
    const found = edgeFindings(root, { top: box(100, 100, 600, 80), bottom: box(100, 1200, 600, 60) }, board, OPTS);
    expect(found.some((f) => f.kind === 'unused' && /band 1020 px tall/.test(f.text))).toBe(true);
  });

  it('passes a board whose words sit inside the margin, with no gap', () => {
    const root = frame([el('top', 'Title'), el('mid', 'Body'), el('low', 'More'), el('bottom', 'Details')]);
    const found = edgeFindings(root, { top: box(72, 100, 936, 80), mid: box(72, 480, 936, 80), low: box(72, 880, 936, 80), bottom: box(72, 1200, 936, 60) }, board, OPTS);
    expect(found).toEqual([]);
  });
});

describe('measured edge checker: every poster and social layout draws clean', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const l of LAYOUTS_HERE as Layout[]) {
    for (const size of l.sizes) {
      for (const variant of VARIANTS) {
        it(`${l.id}/${size}/${variant}: no word is cut, closer than the margin, small, overlapping, or left in a large empty band`, async () => {
          const r = fillLayout(l.id, { theme: THEME, size, content: sampleContent(l, variant, true, true) });
          if (!r.ok) throw new Error(r.errors.join(' | '));
          const b: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
          const design: Design = { ...newDesign('rules', l.id, 'empty', 0), boards: [b], tokens: r.tokens.map((t) => ({ ...t })) };
          const drawn = await drawBoard(design, 'board', { browser });
          const measured = drawn.boxes.boxes as BoardBoxes['boxes'];
          const found = edgeFindings(r.root, measured, { w: r.w, h: r.h }, { margin: SIZES[size].margin, minBody: minBody(size) });
          expect(found.map((f) => `${f.kind}: ${f.text}`)).toEqual([]);
        });
      }
    }
  }
});
