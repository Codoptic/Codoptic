/**
 * Measured faults on posters, drawn in Chromium at each size and length: no word is split across two lines (the shared
 * word-split check), and no words leave the coloured block they sit in (a block's words stay inside its box).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, BoardBoxes, Design, DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { Layout } from '../types';
import { sampleContent, SAMPLE_PICTURE } from './samples';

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

const VARIANTS = ['short', 'typical', 'limit'] as const;
const POSTERS = LAYOUTS.filter((l) => l.family === 'poster') as Layout[];

const isElement = (n: DesignNode): n is DesignElement => 'tag' in n;
const hasWords = (e: DesignElement) => e.children.some((c) => !isElement(c) && c.text.trim());

/** Word-bearing descendants of each coloured block, with the block itself. */
function blockWords(root: DesignElement): Array<{ block: DesignElement; word: DesignElement }> {
  const out: Array<{ block: DesignElement; word: DesignElement }> = [];
  const walk = (e: DesignElement, block?: DesignElement) => {
    const next = e.style.background && e !== root ? e : block;
    if (block && hasWords(e)) out.push({ block, word: e });
    for (const c of e.children) if (isElement(c)) walk(c, next);
  };
  walk(root);
  return out;
}

describe('poster faults, measured: no split word, no word outside its block', () => {
  let browser: Browser | undefined;
  let fonts: Awaited<ReturnType<typeof assetsFor>>;
  beforeAll(async () => {
    browser = await openBrowser();
    fonts = await assetsFor();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const l of POSTERS) {
    for (const size of l.sizes) {
      for (const variant of VARIANTS) {
        for (const theme of THEMES.map((t) => t.id)) {
        it(`${l.id}/${size}/${variant}/${theme}: no word is broken, and words stay inside their block`, async () => {
          const r = fillLayout(l.id, { theme, size, content: sampleContent(l, variant, true, true) });
          if (!r.ok) throw new Error(r.errors.join(' | '));
          const b: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
          const design: Design = { ...newDesign('rules', l.id, 'empty', 0), boards: [b], tokens: r.tokens.map((t) => ({ ...t })), assets: { ...fonts.assets } };
          const drawn = await drawBoard(design, 'board', { browser, picture: true, assets: fonts.urls });
          const problems = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } })
            .filter((f) => f.rule === 'word-split' && f.level === 'fault')
            .map((f) => f.text);
          const measured = drawn.boxes.boxes as BoardBoxes['boxes'];
          for (const { block, word } of blockWords(r.root as DesignElement)) {
            const outer = measured[block.id];
            const inner = measured[word.id];
            if (!outer || !inner) continue;
            const out = inner.x < outer.x - 1 || inner.y < outer.y - 1 || inner.x + inner.w > outer.x + outer.w + 1 || inner.y + inner.h > outer.y + outer.h + 1;
            if (out) problems.push(`"${word.id}" sits outside its block "${block.id}"`);
          }
          expect(problems).toEqual([]);
        });
        }
      }
    }
  }
});
