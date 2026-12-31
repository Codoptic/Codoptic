/**
 * Decks and print pages to look at as a whole: one ten-slide deck per theme (same invented story, three themes), and
 * the price list with four and with thirty items. Draws in headless Chromium into
 * ~/Downloads/codoptic-agent-bench/codesign-layouts/decks/ and writes one labelled sheet per deck. Sample text lives in
 * samples.ts. Nothing is downloaded and no model is called. Usage:
 *   ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/deck-pages.ts
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import type { Layout, SizeKey } from '../types';
import { sampleContent, SAMPLE_PICTURE, type Scenario } from './samples';

const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-layouts', 'decks');
const THEMES = ['paper-serif', 'citrus-play', 'night-ink'];
const DECK: string[] = [
  'slide-cover-bleed', 'slide-agenda-rows', 'slide-dark-metric', 'slide-chart-hero', 'slide-before-after',
  'slide-table', 'slide-picture-band', 'slide-section', 'slide-quote-initials', 'slide-closing-action',
];
const SCENARIO: Scenario = 'bike';

/** A plain abstract picture: sky over sand over a dark field. No words, no people. */
function samplePictureUrl(): string {
  const w = 900;
  const h = 600;
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const band = y / h;
      const wave = Math.sin((x / w) * Math.PI * 2) * 0.04;
      const sky = [126, 170, 196];
      const sand = [222, 196, 150];
      const dark = [52, 74, 60];
      const mix = (a: number[], b: number[], t: number) => a.map((v, k) => Math.round(v + (b[k]! - v) * Math.min(1, Math.max(0, t))));
      const c = band < 0.56 + wave ? mix(sky, sand, band * 1.6) : mix(sand, dark, (band - 0.56 - wave) * 2.4);
      png.data[i] = c[0]!;
      png.data[i + 1] = c[1]!;
      png.data[i + 2] = c[2]!;
      png.data[i + 3] = 255;
    }
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

const FONT_FILES: Array<{ id: string; file: string; family: string; weight?: string }> = [
  { id: 'font-inter-400', file: '@fontsource/inter/files/inter-latin-400-normal.woff2', family: 'Inter', weight: '400' },
  { id: 'font-inter-600', file: '@fontsource/inter/files/inter-latin-600-normal.woff2', family: 'Inter', weight: '600' },
  { id: 'font-inter-700', file: '@fontsource/inter/files/inter-latin-700-normal.woff2', family: 'Inter', weight: '700' },
  { id: 'font-jetbrains', file: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', family: 'JetBrains Mono' },
];

async function assetsFor(pictureUrl: string): Promise<{ assets: Design['assets']; urls: Record<string, string> }> {
  const root = path.join(process.cwd(), 'node_modules');
  const assets: Design['assets'] = { [SAMPLE_PICTURE.asset]: { file: 'sample-picture.png', mime: 'image/png', name: 'sample-picture.png', w: 900, h: 600 } };
  const urls: Record<string, string> = { [SAMPLE_PICTURE.asset]: pictureUrl };
  for (const f of FONT_FILES) {
    const bytes = await readFile(path.join(root, f.file));
    assets[f.id] = { file: f.file.split('/').pop()!, mime: 'font/woff2', name: f.family, family: f.family, ...(f.weight ? { weight: f.weight } : {}) };
    urls[f.id] = `data:font/woff2;base64,${bytes.toString('base64')}`;
  }
  return { assets, urls };
}

async function drawOne(
  browser: Awaited<ReturnType<typeof openBrowser>>,
  assets: Design['assets'],
  urls: Record<string, string>,
  layout: Layout,
  size: SizeKey,
  theme: string,
  content: Record<string, unknown>,
  file: string,
): Promise<void> {
  const fill = fillLayout(layout.id, { theme, size, content });
  if (!fill.ok) throw new Error(`${layout.id} ${theme}: ${fill.errors.join(' | ')}`);
  const board: Board = { id: 'board', name: layout.id, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
  const design: Design = { ...newDesign('deck', layout.id, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })), assets: { ...assets } };
  const drawn = await drawBoard(design, 'board', { browser, picture: true, assets: urls });
  if (drawn.png) await writeFile(file, drawn.png);
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const pictureUrl = samplePictureUrl();
  const { assets, urls } = await assetsFor(pictureUrl);
  const browser = await openBrowser();
  try {
    for (const theme of THEMES) {
      const cells: string[] = [];
      for (const [i, id] of DECK.entries()) {
        const layout = findLayout(id)!;
        const file = path.join(OUT, `deck-${theme}-${String(i + 1).padStart(2, '0')}-${id}.png`);
        await drawOne(browser, assets, urls, layout, layout.defaultSize, theme, sampleContent(layout, 'typical', true, true, SCENARIO), file);
        cells.push(`<figure><img src="${path.basename(file)}"><figcaption>${i + 1}. ${id}</figcaption></figure>`);
      }
      const html = `<!doctype html><meta charset="utf-8"><title>deck ${theme}</title>
<style>body{margin:0;padding:24px;font:14px system-ui;background:#fff;color:#111}h1{font-size:18px;margin:0 0 16px}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:18px}figure{margin:0}img{width:100%;border:1px solid #ccc;display:block}
figcaption{margin-top:6px;font-size:12px;color:#333}</style>
<h1>Deck: ten slides, theme ${theme}</h1><div class="grid">${cells.join('')}</div>`;
      const htmlPath = path.join(OUT, `deck-${theme}.html`);
      await writeFile(htmlPath, html);
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await page.goto(`file://${htmlPath}`, { waitUntil: 'load' });
      await page.screenshot({ path: path.join(OUT, `deck-${theme}.png`), fullPage: true });
      await page.close();
      console.log(`deck ${theme}: ${cells.length} slides -> ${path.join(OUT, `deck-${theme}.png`)}`);
    }

    // The price list with four items and with thirty items, on the same theme.
    const price = findLayout('price-list')!;
    const rows = (n: number) => ({ columns: ['Item', 'Price'], rows: Array.from({ length: n }, (_, k) => [SHORTS[k % SHORTS.length]!, `$${(k * 3 + 4).toFixed(2)}`]) });
    for (const n of [4, 30]) {
      const file = path.join(OUT, `price-list-${n}-items.png`);
      await drawOne(browser, assets, urls, price, 'page', 'paper-serif', { kicker: 'Season menu', title: 'Prices for the season', rows: rows(n), price_note: 'All prices include tax.' }, file);
    }
    console.log(`price lists: 4 and 30 items -> ${OUT}`);
  } finally {
    await closeBrowser(browser);
  }
}

const SHORTS = ['Sourdough loaf', 'Seeded rye', 'Almond croissant', 'Ham and cheese roll', 'Cinnamon scroll', 'Plain baguette', 'Focaccia slab', 'Fruit loaf', 'Lemon tart', 'Flat white', 'Long black', 'Chai latte', 'Cold brew', 'Filter coffee', 'Mineral water', 'Weekend box, small', 'Birthday cake, 20 cm', 'Gift card', 'Cookie, double choc', 'Granola jar', 'Jam, 250 g', 'Tote bag, linen', 'Apple turnover', 'Pain au chocolat', 'Hot chocolate', 'Orange juice', 'Banana bread slice', 'Bread knife', 'Brown roll, pack of four', 'Weekend box, large'];

void main();
