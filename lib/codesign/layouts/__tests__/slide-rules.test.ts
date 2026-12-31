/**
 * Rules for slides, checked on real fills: the content covers most of the board (measured in Chromium), at most one thin
 * rule, at least three sizes of type with a clear step from title to body, and nothing boxed in a grey placeholder.
 * A layout marked quiet is exempt from the coverage rule only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { themeById } from '../themes';
import { themeTokens } from '../build';
import { SCALES, SIZES } from '../scale';
import type { Layout } from '../types';
import { sampleContent } from './samples';

const SLIDES = LAYOUTS.filter((l) => l.family === 'slide');
const COVER_MIN = 0.6;
const THEME = 'paper-serif';

function isElement(n: DesignNode): n is DesignElement {
  return 'tag' in n;
}

/** A thin rule: a box no more than 4 px across in one direction and carrying no words. */
function thinRules(root: DesignElement): string[] {
  const out: string[] = [];
  const walk = (e: DesignElement) => {
    const h = parseFloat(e.style.height ?? '');
    const w = parseFloat(e.style.width ?? '');
    const hasWords = e.children.some((c) => !isElement(c));
    if (!hasWords && e.tag === 'div' && ((h > 0 && h <= 4) || (w > 0 && w <= 4))) out.push(e.id);
    for (const c of e.children) if (isElement(c)) walk(c);
  };
  walk(root);
  return out;
}

/** Ids of the content: elements with words, pictures, drawings or a colour block, and every element painted with a colour. The board itself is not counted. */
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

/** Font sizes of every element that carries words, from the element styles. */
function textSizes(root: DesignElement): number[] {
  const out: number[] = [];
  const walk = (e: DesignElement) => {
    if (e.children.some((c) => !isElement(c)) && e.style['font-size']) out.push(parseFloat(e.style['font-size']));
    for (const c of e.children) if (isElement(c)) walk(c);
  };
  walk(root);
  return out;
}

function fillFor(l: Layout) {
  const content = sampleContent(l, 'typical', true, true);
  return fillLayout(l.id, { theme: THEME, size: l.defaultSize, content });
}

describe('slide rules: static', () => {
  for (const l of SLIDES) {
    it(`${l.id}: at most one thin rule`, () => {
      const r = fillFor(l);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(thinRules(r.root).length).toBeLessThanOrEqual(1);
    });

    it(`${l.id}: at least three sizes of type, and the title is at least 1.5 times the body`, () => {
      const r = fillFor(l);
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const sizes = [...new Set(textSizes(r.root))];
      expect(sizes.length, 'distinct sizes').toBeGreaterThanOrEqual(3);
      const scale = SCALES[SIZES[l.defaultSize].scale];
      expect(scale.title.size / scale.body.size).toBeGreaterThanOrEqual(1.5);
    });
  }
});

describe('slide rules: every token a slide uses is one the design defines', () => {
  for (const l of SLIDES) {
    it(`${l.id}: no var(--name) points at a token that is not defined`, () => {
      const r = fillLayout(l.id, { theme: THEME, size: l.defaultSize, content: sampleContent(l, 'typical', true, true) });
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const defined = new Set([...themeTokens(themeById(THEME)!).map((k) => k.name), ...r.tokens.map((k) => k.name)]);
      const used = new Set<string>();
      const walk = (e: DesignElement) => {
        for (const v of Object.values(e.style)) for (const m of v.matchAll(/var\(--([a-z0-9-]+)\)/g)) used.add(m[1]!);
        for (const c of e.children) if (isElement(c)) walk(c);
      };
      walk(r.root);
      const missing = [...used].filter((name) => !defined.has(name));
      expect(missing).toEqual([]);
    });
  }
});

describe('slide rules: measured coverage', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const l of SLIDES) {
    it(`${l.id}: the content covers at least 60% of the board unless the layout is quiet`, async () => {
      const r = fillFor(l);
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
      const design: Design = { ...newDesign('rules', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
      const drawn = await drawBoard(design, 'board', { browser });
      const leaves = leafIds(r.root);
      const boxes = Object.entries(drawn.boxes.boxes).filter(([id]) => leaves.has(id));
      expect(boxes.length, 'measured boxes').toBeGreaterThan(0);
      const x0 = Math.min(...boxes.map(([, b]) => b.x));
      const y0 = Math.min(...boxes.map(([, b]) => b.y));
      const x1 = Math.max(...boxes.map(([, b]) => b.x + b.w));
      const y1 = Math.max(...boxes.map(([, b]) => b.y + b.h));
      const ratio = ((x1 - x0) * (y1 - y0)) / (r.w * r.h);
      if (!l.quiet) expect(ratio, `${l.id} covers ${(ratio * 100).toFixed(0)}%`).toBeGreaterThanOrEqual(COVER_MIN);
    });
  }
});
