/**
 * Measured faults on the layouts that are not slides (report, poster, social, phone, web, dashboard, price, certificate):
 * each layout is drawn in Chromium at every size it offers, in every theme, with short, typical and limit content. The
 * shared checks read the boxes it measured: no words over a line or a picture (overlap), past the edge of their card
 * (clipped), out of the board (outside), past their box (overflow), under another element (covered), or a word split.
 * One test per layout, size and theme; its three content lengths share one browser page. Fluid boards and web pages may
 * grow in height, and are judged only by the same checks as every other board.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { Layout } from '../types';
import { sampleContent, SAMPLE_PICTURE, type Variant } from './samples';

/** The fonts installed in node_modules, registered as the design's own faces, as the gallery does. */
const FONT_FILES: Array<{ id: string; file: string; family: string; weight?: string }> = [
  { id: 'font-inter-400', file: '@fontsource/inter/files/inter-latin-400-normal.woff2', family: 'Inter', weight: '400' },
  { id: 'font-inter-600', file: '@fontsource/inter/files/inter-latin-600-normal.woff2', family: 'Inter', weight: '600' },
  { id: 'font-inter-700', file: '@fontsource/inter/files/inter-latin-700-normal.woff2', family: 'Inter', weight: '700' },
  { id: 'font-jetbrains', file: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', family: 'JetBrains Mono' },
];

async function assetsFor(): Promise<{ assets: Design['assets']; urls: Record<string, string> }> {
  const root = path.join(process.cwd(), 'node_modules');
  const png = new PNG({ width: 4, height: 4 });
  png.data.fill(200);
  const assets: Design['assets'] = {
    [SAMPLE_PICTURE.asset]: { file: 'sample-picture.png', mime: 'image/png', name: 'sample-picture.png', w: 4, h: 4 },
  };
  const urls: Record<string, string> = { [SAMPLE_PICTURE.asset]: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` };
  for (const f of FONT_FILES) {
    const bytes = await readFile(path.join(root, f.file));
    assets[f.id] = { file: f.file.split('/').pop()!, mime: 'font/woff2', name: f.family, family: f.family, ...(f.weight ? { weight: f.weight } : {}) };
    urls[f.id] = `data:font/woff2;base64,${bytes.toString('base64')}`;
  }
  return { assets, urls };
}

const VARIANTS: Variant[] = ['short', 'typical', 'limit'];
const isElement = (n: DesignNode): n is DesignElement => 'tag' in n;

/**
 * The ids of each drawn illustration: its svg and every shape inside it. An illustration bleeds off its frame by design, and
 * the frame clips it (overflow hidden), so its shapes are not checked for 'outside'. The frame, the words and every other
 * element are still checked, and so is the illustration's frame: a drawing is never allowed to push its frame off the board.
 */
function artIds(root: DesignElement): Set<string> {
  const out = new Set<string>();
  const walk = (e: DesignElement, inArt: boolean) => {
    const art = inArt || e.tag === 'svg';
    if (art) out.add(e.id);
    for (const c of e.children) if (isElement(c)) walk(c, art);
  };
  walk(root, false);
  return out;
}
const FAULT_RULES = new Set(['overlap', 'clipped', 'outside', 'overflow', 'covered', 'word-split']);
const PAGE_LAYOUTS: Layout[] = LAYOUTS.filter((l) => ['report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'].includes(l.family));

/**
 * Every theme. If this file ever takes over four minutes on --maxWorkers=3, run only the four most different themes
 * (paper-serif, high-contrast, night-ink and plain-corporate) and say so here.
 */
const THEME_IDS = THEMES.map((t) => t.id);

describe('page faults, measured: no words over a line, past a card, outside the board or split', () => {
  let browser: Browser | undefined;
  let fonts: Awaited<ReturnType<typeof assetsFor>>;
  beforeAll(async () => {
    browser = await openBrowser();
    fonts = await assetsFor();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const l of PAGE_LAYOUTS) {
    for (const size of l.sizes) {
      for (const theme of THEME_IDS) {
        it(`${l.id}/${size}/${theme}: short, typical and limit content have no fault`, async () => {
          const problems: string[] = [];
          for (const variant of VARIANTS) {
            const r = fillLayout(l.id, { theme, size: size as never, content: sampleContent(l, variant, true, true) });
            if (!r.ok) throw new Error(`${variant}: ${r.errors.join(' | ')}`);
            const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
            const design: Design = { ...newDesign('page-faults', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })), assets: { ...fonts.assets } };
            const drawn = await drawBoard(design, 'board', { browser, assets: fonts.urls });
            const art = artIds(r.root as DesignElement);
            const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } })
              .filter((f) => f.level === 'fault' && FAULT_RULES.has(f.rule))
              .filter((f) => !(f.rule === 'outside' && f.element && art.has(f.element)));
            for (const f of faults) problems.push(`${variant}: ${f.rule}: ${f.text}`);
          }
          expect(problems).toEqual([]);
        }, 120_000);
      }
    }
  }
});
