/**
 * Composes whole pages from the web sections: two made-up businesses, each a page of sections stacked in order, plus one
 * phone set (home, list, detail) for one app. Writes PNGs into the bench folder. Nothing is downloaded and no model is called.
 * Usage: ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/compose-web.ts
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import type { SizeKey } from '../types';
import { SAMPLE_PICTURE } from './samples';
import { LARK, PHONE_APP, RIVERSIDE, type WebSampleValue } from './samples-web';

const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-layouts', 'pages');
const FONT_FILES = [
  { id: 'font-inter-400', file: '@fontsource/inter/files/inter-latin-400-normal.woff2', family: 'Inter', weight: '400' },
  { id: 'font-inter-600', file: '@fontsource/inter/files/inter-latin-600-normal.woff2', family: 'Inter', weight: '600' },
  { id: 'font-inter-700', file: '@fontsource/inter/files/inter-latin-700-normal.woff2', family: 'Inter', weight: '700' },
  { id: 'font-jetbrains', file: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', family: 'JetBrains Mono' },
];

/** The sample picture: sky, sand and a dark field. No people, no words. */
function pictureUrl(): string {
  const w = 900;
  const h = 600;
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const i = (y * w + x) * 4;
    const band = y / h;
    const sky = [126, 170, 196];
    const sand = [222, 196, 150];
    const dark = [52, 74, 60];
    const mix = (a: number[], b: number[], t: number) => a.map((v, k) => Math.round(v + (b[k]! - v) * Math.min(1, Math.max(0, t))));
    const c = band < 0.56 ? mix(sky, sand, band * 1.6) : mix(sand, dark, (band - 0.56) * 2.4);
    png.data[i] = c[0]!; png.data[i + 1] = c[1]!; png.data[i + 2] = c[2]!; png.data[i + 3] = 255;
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

async function assets(): Promise<{ assets: Design['assets']; urls: Record<string, string> }> {
  const root = path.join(process.cwd(), 'node_modules');
  const out: Design['assets'] = { [SAMPLE_PICTURE.asset]: { file: 'sample-picture.png', mime: 'image/png', name: 'sample-picture.png', w: 900, h: 600 } };
  const urls: Record<string, string> = { [SAMPLE_PICTURE.asset]: pictureUrl() };
  for (const f of FONT_FILES) {
    const bytes = await readFile(path.join(root, f.file));
    out[f.id] = { file: f.file.split('/').pop()!, mime: 'font/woff2', name: f.family, family: f.family, ...(f.weight ? { weight: f.weight } : {}) };
    urls[f.id] = `data:font/woff2;base64,${bytes.toString('base64')}`;
  }
  return { assets: out, urls };
}

/** The content one layout needs from one business's words: each slot's name, picture where it is a picture. */
function contentFor(layoutId: string, business: Record<string, WebSampleValue>): Record<string, unknown> {
  const layout = findLayout(layoutId)!;
  const out: Record<string, unknown> = {};
  for (const slot of layout.slots) {
    if (slot.kind === 'picture') { out[slot.name] = SAMPLE_PICTURE; continue; }
    const v = business[slot.name];
    if (v !== undefined) out[slot.name] = v;
  }
  return out;
}

async function drawSection(browser: Awaited<ReturnType<typeof openBrowser>>, shared: Awaited<ReturnType<typeof assets>>, layoutId: string, size: SizeKey, theme: string, content: Record<string, unknown>): Promise<PNG> {
  const fill = fillLayout(layoutId, { theme, size, content: content as never });
  if (!fill.ok) throw new Error(`${layoutId} (${size}): ${fill.errors.join(' | ')}`);
  const board: Board = { id: 'board', name: layoutId, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
  const design: Design = { ...newDesign('compose', layoutId, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })), assets: { ...shared.assets } };
  const drawn = await drawBoard(design, 'board', { browser, picture: true, assets: shared.urls });
  if (!drawn.png) throw new Error(`${layoutId}: nothing drawn`);
  return PNG.sync.read(Buffer.from(drawn.png));
}

/** Stacks PNGs top to bottom, or side by side, on a plain background with a gap. */
function stack(images: PNG[], horizontal: boolean, gap: number, bg: [number, number, number]): PNG {
  const w = horizontal ? images.reduce((s, i) => s + i.width, 0) + gap * (images.length - 1) : Math.max(...images.map((i) => i.width));
  const h = horizontal ? Math.max(...images.map((i) => i.height)) : images.reduce((s, i) => s + i.height, 0) + gap * (images.length - 1);
  const out = new PNG({ width: w, height: h });
  for (let p = 0; p < out.data.length; p += 4) { out.data[p] = bg[0]; out.data[p + 1] = bg[1]; out.data[p + 2] = bg[2]; out.data[p + 3] = 255; }
  let offset = 0;
  for (const img of images) {
    const dx = horizontal ? offset : 0;
    const dy = horizontal ? 0 : offset;
    PNG.bitblt(img, out, 0, 0, img.width, img.height, dx, dy);
    offset += (horizontal ? img.width : img.height) + gap;
  }
  return out;
}

const PAGES: Array<{ name: string; theme: string; business: Record<string, WebSampleValue>; sections: string[] }> = [
  { name: 'riverside-bakery', theme: 'citrus-play', business: RIVERSIDE, sections: ['web-nav', 'web-hero', 'web-features', 'web-picture-right', 'web-numbers', 'web-quote', 'web-prices', 'web-faq', 'web-cta', 'web-footer'] },
  { name: 'lark-hollow', theme: 'harbour-cool', business: LARK, sections: ['web-nav', 'web-hero-centre', 'web-features', 'web-picture-left', 'web-numbers', 'web-quote', 'web-prices', 'web-faq', 'web-cta', 'web-footer'] },
];

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const shared = await assets();
  const browser = await openBrowser();
  try {
    for (const page of PAGES) {
      const images: PNG[] = [];
      for (const id of page.sections) images.push(await drawSection(browser, shared, id, 'web', page.theme, contentFor(id, page.business)));
      await writeFile(path.join(OUT, `page-${page.name}.png`), PNG.sync.write(stack(images, false, 0, [255, 255, 255])));
      console.log(`page ${page.name}: ${page.sections.length} sections, ${images.reduce((h, i) => h + i.height, 0)} px tall`);
    }
    // One app, three screens side by side: home, list and detail, with the same words throughout.
    const app = [
      ['phone-home', 'citrus-play'], ['phone-list', 'citrus-play'], ['phone-detail', 'citrus-play'],
    ] as const;
    const phoneImages: PNG[] = [];
    for (const [id, theme] of app) phoneImages.push(await drawSection(browser, shared, id, 'phone', theme, contentFor(id, { ...RIVERSIDE, ...PHONE_APP })));
    await writeFile(path.join(OUT, 'phone-set-riverside-app.png'), PNG.sync.write(stack(phoneImages, true, 24, [236, 236, 236])));
    console.log('phone set: 3 screens');
  } finally {
    await closeBrowser(browser);
  }
}

void main().catch((err) => { console.error(err); process.exitCode = 1; });
