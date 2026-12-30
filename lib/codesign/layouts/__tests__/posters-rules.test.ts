/**
 * Rules for posters and social boards, checked on real fills: content covers at least 60% of each board (measured in
 * Chromium), body text meets the reading minimum for its format, at least three type sizes with the title well above the
 * body, at most one thin rule, and no colour token left undefined. Each layout is checked at little, typical and much content.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { themeTokens } from '../build';
import { themeById } from '../themes';
import { STORY_BOTTOM, STORY_TOP } from '../families/social';
import { SCALES, SIZES } from '../scale';
import type { Layout, SizeKey } from '../types';
import { sampleContent } from './samples';

const FAMILIES = new Set(['poster', 'social']);
const LAYOUTS_HERE = LAYOUTS.filter((l) => FAMILIES.has(l.family));
const COVER_MIN = 0.6;
const THEME = 'paper-serif';
const VARIANTS = ['short', 'typical', 'limit'] as const;

/** Reading minimum for body text in px: a poster's body is 1/45 of its height, a social post is 28 px. */
function bodyMin(size: SizeKey): number {
  const s = SIZES[size];
  return s.kind === 'poster' ? s.h / 45 : 28;
}

function isElement(n: DesignNode): n is DesignElement {
  return 'tag' in n;
}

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

/** Font sizes of elements that carry words, with whether the words are set in capitals (labels). */
function textSizes(root: DesignElement): Array<{ id: string; size: number; caps: boolean }> {
  const out: Array<{ id: string; size: number; caps: boolean }> = [];
  const walk = (e: DesignElement) => {
    if (e.children.some((c) => !isElement(c)) && e.style['font-size']) {
      out.push({ id: e.id, size: parseFloat(e.style['font-size']), caps: e.style['text-transform'] === 'uppercase' });
    }
    for (const c of e.children) if (isElement(c)) walk(c);
  };
  walk(root);
  return out;
}

/**
 * Share of the usable area that the content's bounding box covers. A story's usable area is the board without its top
 * and bottom safe zones, which the app draws over, so the story rule is measured there; every other board uses the whole board.
 */
function coverage(boxes: Array<{ x: number; y: number; w: number; h: number }>, board: { w: number; h: number }, zone: { top: number; bottom: number } = { top: 0, bottom: 0 }): number {
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  const top = zone.top;
  const bottom = board.h - zone.bottom;
  const clipped = Math.max(0, Math.min(y1, bottom) - Math.max(y0, top));
  return ((x1 - x0) * clipped) / (board.w * (bottom - top));
}

function fillFor(l: Layout, size: SizeKey, variant: (typeof VARIANTS)[number]) {
  return fillLayout(l.id, { theme: THEME, size, content: sampleContent(l, variant, true, true) });
}

describe('poster and social rules: static, every size and every length', () => {
  for (const l of LAYOUTS_HERE) {
    for (const size of l.sizes) {
      for (const variant of VARIANTS) {
        it(`${l.id}/${size}/${variant}: body text meets the reading minimum, three type sizes, title well above body, one thin rule at most`, () => {
          const r = fillFor(l, size, variant);
          if (!r.ok) throw new Error(r.errors.join(' | '));
          const sizes = textSizes(r.root);
          const body = sizes.filter((t) => !t.caps);
          const small = body.filter((t) => t.size < bodyMin(size));
          expect(small.map((t) => `${t.id} ${t.size}px`), 'body text under the minimum').toEqual([]);
          expect(new Set(sizes.map((t) => t.size)).size, 'distinct sizes').toBeGreaterThanOrEqual(3);
          const scale = SCALES[SIZES[size].scale];
          expect(scale.title.size / scale.body.size).toBeGreaterThanOrEqual(1.5);
          expect(thinRules(r.root).length).toBeLessThanOrEqual(1);
        });
      }
    }
  }
});

describe('poster and social rules: every token a board uses is one the design defines', () => {
  for (const l of LAYOUTS_HERE) {
    it(`${l.id}: no var(--name) points at an undefined token`, () => {
      const r = fillFor(l, l.defaultSize, 'typical');
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const defined = new Set([...themeTokens(themeById(THEME)!).map((k) => k.name), ...r.tokens.map((k) => k.name)]);
      const used = new Set<string>();
      const walk = (e: DesignElement) => {
        for (const v of Object.values(e.style)) for (const m of v.matchAll(/var\(--([a-z0-9-]+)\)/g)) used.add(m[1]!);
        for (const c of e.children) if (isElement(c)) walk(c);
      };
      walk(r.root);
      expect([...used].filter((name) => !defined.has(name))).toEqual([]);
    });
  }
});

describe('poster and social rules: measured coverage in Chromium', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const l of LAYOUTS_HERE) {
    for (const size of l.sizes) {
      for (const variant of ['short', 'typical'] as const) {
        it(`${l.id}/${size}/${variant}: content covers at least 60% of the board`, async () => {
          const r = fillFor(l, size, variant);
          if (!r.ok) throw new Error(r.errors.join(' | '));
          const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
          const design: Design = { ...newDesign('rules', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
          const drawn = await drawBoard(design, 'board', { browser });
          const leaves = leafIds(r.root);
          const boxes = Object.entries(drawn.boxes.boxes).filter(([id]) => leaves.has(id));
          expect(boxes.length, 'measured boxes').toBeGreaterThan(0);
          const zone = size === 'story' ? { top: STORY_TOP, bottom: STORY_BOTTOM } : undefined;
          const ratio = coverage(boxes.map(([, b]) => b), { w: r.w, h: r.h }, zone);
          expect(ratio, `${l.id} ${size} ${variant} covers ${(ratio * 100).toFixed(0)}%`).toBeGreaterThanOrEqual(COVER_MIN);
        });
      }
    }
  }
});

describe('poster and social rules: the coverage measure', () => {
  const story = { w: 1080, h: 1920 };
  const zone = { top: STORY_TOP, bottom: STORY_BOTTOM };

  it('counts a story against its usable area, so a full-width block that fills it passes', () => {
    const fill = [{ x: 88, y: STORY_TOP, w: 904, h: story.h - STORY_TOP - STORY_BOTTOM }];
    expect(coverage(fill, story, zone)).toBeGreaterThanOrEqual(COVER_MIN);
  });

  it('still fails a story with one small line of text', () => {
    const oneLine = [{ x: 88, y: 900, w: 420, h: 36 }];
    expect(coverage(oneLine, story, zone)).toBeLessThan(COVER_MIN);
  });

  it('ignores words that sit in a story safe zone once they are clipped to the usable area', () => {
    const inSafeZone = [{ x: 88, y: 0, w: 904, h: STORY_TOP }];
    expect(coverage(inSafeZone, story, zone)).toBe(0);
  });
});
