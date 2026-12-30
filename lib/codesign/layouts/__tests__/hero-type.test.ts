/**
 * The web hero headline: a strong size at 1440 and at 390, balanced lines, and no word split across two lines.
 * The style test fails on the old hero, which let the browser break a long word mid-word.
 * The draw test puts a short, a long (the 60 character limit) and a Japanese headline on both sizes.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { findLayout } from '../catalogue';
import { words } from '../build';
import { fillLayout } from '../fill';
import { themeById } from '../themes';
import { SCALES } from '../scale';
import { sampleContent, SAMPLE_PICTURE } from './samples';

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const TITLES = {
  short: 'Bread for the street',
  long: 'Bread, pastries and coffee baked fresh every single morning',
  japanese: '毎朝焼きたてのパンとお菓子をお届けします',
} as const;

describe('the hero headline keeps its words whole', () => {
  it('lets the browser wrap the headline at spaces only: no break inside a word', () => {
    const theme = themeById('harbour-cool')!;
    const node = words('title', 'hero', 'Bread, pastries and coffee', theme, SCALES.web, 0);
    expect(node.style['overflow-wrap']).toBe('normal');
    expect(node.style['text-wrap']).toBe('balance');
  });
});

describe('the hero headline in a browser, at 1440 and 390', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  }, 60_000);
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const size of ['web', 'web-phone'] as const) {
    for (const [name, title] of Object.entries(TITLES)) {
      it(`${size} with a ${name} title: no word split, nothing cut off, a strong size`, async () => {
        const layout = findLayout('web-hero')!;
        const content = sampleContent(layout, 'typical', true, false);
        content['hero_title'] = title;
        const fill = fillLayout('web-hero', { theme: 'harbour-cool', size, content: content as never });
        expect(fill.ok, fill.ok ? '' : fill.errors.join('; ')).toBe(true);
        if (!fill.ok) return;
        const board: Board = { id: 'board', name: 'hero', page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
        const design: Design = { ...newDesign('hero-type', title, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })) };
        const drawn = await drawBoard(design, 'board', { browser });
        const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } })
          .filter((f) => f.level === 'fault' && ['word-split', 'overflow', 'outside'].includes(f.rule))
          .map((f) => f.text);
        expect(faults).toEqual([]);
        const hero = drawn.boxes.boxes['hero_title'];
        expect(hero?.size ?? 0).toBeGreaterThanOrEqual(size === 'web' ? 90 : 46);
        // A Latin headline over one line never leaves a single word alone on its last line (a Japanese run has no spaces, so it is left out).
        if (name !== 'japanese' && (hero?.lines ?? 1) > 1) expect(hero?.lastWords ?? 0, 'words on the last line').toBeGreaterThanOrEqual(2);
      }, 60_000);
    }
  }

  it('with a picture beside it, the long headline keeps its words whole and its last line has two words', async () => {
    const layout = findLayout('web-hero')!;
    const content = sampleContent(layout, 'typical', true, true);
    content['hero_title'] = TITLES.long;
    const fill = fillLayout('web-hero', { theme: 'harbour-cool', size: 'web', content: content as never });
    expect(fill.ok, fill.ok ? '' : fill.errors.join('; ')).toBe(true);
    if (!fill.ok) return;
    const board: Board = { id: 'board', name: 'hero', page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
    const design: Design = { ...newDesign('hero-type', 'picture', 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })), assets: { [SAMPLE_PICTURE.asset]: { file: 'sample.png', mime: 'image/png', name: 'sample.png', w: 900, h: 600 } } };
    const drawn = await drawBoard(design, 'board', { browser, assets: { [SAMPLE_PICTURE.asset]: PIXEL } });
    const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } })
      .filter((f) => f.level === 'fault' && ['word-split', 'overflow', 'outside', 'covered'].includes(f.rule))
      .map((f) => f.text);
    expect(faults).toEqual([]);
    expect(drawn.boxes.boxes['hero_title']?.lastWords ?? 0).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
