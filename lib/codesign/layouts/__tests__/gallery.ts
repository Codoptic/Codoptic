/**
 * Gallery: fills every layout with invented content and draws it in headless Chromium, into
 * ~/Downloads/codoptic-agent-bench/codesign-layouts/. Run one family at a time, on the shared Mac:
 *   GALLERY_FAMILY=slide ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/gallery.ts
 * Writes one PNG per board, the checker findings per family, and one labelled contact sheet per family.
 * Sample text lives only here and in the tests. Nothing is downloaded and no model is called.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { Family, Layout, SizeKey } from '../types';
import { sampleContent, SAMPLE_PICTURE } from './samples';

const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-layouts');
const FAMILY = process.env.GALLERY_FAMILY as Family | undefined;
const ONLY = (process.env.GALLERY_ONLY ?? '').split(',').filter(Boolean);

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

/** The planned free fonts that are already in node_modules (Inter, JetBrains Mono), registered as the design's own faces. Source Serif 4 is not installed, so its stack falls back. */
const FONT_FILES: Array<{ id: string; file: string; family: string; weight?: string }> = [
  { id: 'font-inter-400', file: '@fontsource/inter/files/inter-latin-400-normal.woff2', family: 'Inter', weight: '400' },
  { id: 'font-inter-600', file: '@fontsource/inter/files/inter-latin-600-normal.woff2', family: 'Inter', weight: '600' },
  { id: 'font-inter-700', file: '@fontsource/inter/files/inter-latin-700-normal.woff2', family: 'Inter', weight: '700' },
  { id: 'font-jetbrains', file: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', family: 'JetBrains Mono' },
];

async function galleryAssets(pictureUrl: string): Promise<{ assets: Design['assets']; urls: Record<string, string> }> {
  const root = path.join(process.cwd(), 'node_modules');
  const assets: Design['assets'] = {
    [SAMPLE_PICTURE.asset]: { file: 'sample-picture.png', mime: 'image/png', name: 'sample-picture.png', w: 900, h: 600 },
  };
  const urls: Record<string, string> = { [SAMPLE_PICTURE.asset]: pictureUrl };
  for (const f of FONT_FILES) {
    const bytes = await readFile(path.join(root, f.file));
    assets[f.id] = { file: f.file.split('/').pop()!, mime: 'font/woff2', name: f.family, family: f.family, ...(f.weight ? { weight: f.weight } : {}) };
    urls[f.id] = `data:font/woff2;base64,${bytes.toString('base64')}`;
  }
  return { assets, urls };
}

/** Three themes per layout, rotated so every theme gets used across the family. */
function themesFor(index: number): string[] {
  const n = THEMES.length;
  return [0, 1, 2].map((k) => THEMES[(index * 3 + k) % n]!.id);
}

interface Job {
  layout: Layout;
  size: SizeKey;
  theme: string;
  label: string;
  content: Record<string, unknown>;
}

function jobsFor(layout: Layout, index: number): Job[] {
  const jobs: Job[] = [];
  for (const size of layout.sizes) {
    const themes = themesFor(index);
    themes.forEach((theme, t) => {
      const variants: Array<{ label: string; content: Record<string, unknown> }> = [
        { label: 'typical', content: sampleContent(layout, 'typical', true, true) },
        { label: 'short-required', content: sampleContent(layout, 'short', false, t !== 2) },
        { label: 'long-all', content: sampleContent(layout, 'limit', true, true) },
      ];
      for (const v of variants) jobs.push({ layout, size, theme, label: v.label, content: v.content });
    });
  }
  return jobs;
}

interface Result {
  layout: string;
  size: SizeKey;
  theme: string;
  label: string;
  ok: boolean;
  errors: string[];
  findings: string[];
  file?: string;
}

async function main(): Promise<void> {
  const family = FAMILY;
  const layouts = LAYOUTS
    .filter((l) => (family ? l.family === family : true))
    .filter((l) => (ONLY.length ? ONLY.includes(l.id) : true));
  if (layouts.length === 0) throw new Error('No layouts match GALLERY_FAMILY or GALLERY_ONLY.');
  const pictureUrl = samplePictureUrl();
  const { assets, urls } = await galleryAssets(pictureUrl);
  // A full family run replaces its pictures: themes that a run no longer draws must not stay behind as stale pictures.
  if (!ONLY.length && family) {
    const dir = path.join(OUT, family);
    const { readdir, unlink } = await import('node:fs/promises');
    for (const name of await readdir(dir).catch(() => [] as string[])) if (name.endsWith('.png')) await unlink(path.join(dir, name));
  }
  const browser = await openBrowser();
  const results: Result[] = [];
  const byFamily = new Map<Family, string[]>();
  try {
    for (const [index, layout] of layouts.entries()) {
      const dir = path.join(OUT, layout.family);
      await mkdir(dir, { recursive: true });
      for (const job of jobsFor(layout, index)) {
        const fill = fillLayout(layout.id, { theme: job.theme, size: job.size, content: job.content });
        const name = `${layout.id}__${job.size}__${job.theme}__${job.label}`;
        if (!fill.ok) {
          results.push({ layout: layout.id, size: job.size, theme: job.theme, label: job.label, ok: false, errors: fill.errors, findings: [] });
          continue;
        }
        const board: Board = { id: 'board', name: layout.id, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
        const design: Design = { ...newDesign('gallery', name, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })), assets: { ...assets } };
        const drawn = await drawBoard(design, 'board', { browser, picture: true, assets: urls });
        const file = path.join(dir, `${name}.png`);
        if (drawn.png) await writeFile(file, drawn.png);
        const findings = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).map((f) => `${f.level} ${f.rule}: ${f.text}`);
        results.push({ layout: layout.id, size: job.size, theme: job.theme, label: job.label, ok: true, errors: [], findings, file });
      }
      const list = byFamily.get(layout.family) ?? [];
      list.push(layout.id);
      byFamily.set(layout.family, list);
    }
  } finally {
    await closeBrowser(browser);
  }
  const families = [...new Set(layouts.map((l) => l.family))];
  for (const f of families) {
    const rows = results.filter((r) => LAYOUTS.find((l) => l.id === r.layout)?.family === f);
    await writeFile(path.join(OUT, `${f}-results.json`), JSON.stringify(rows, null, 2));
    const failed = rows.filter((r) => !r.ok).length;
    const faults = rows.reduce((n, r) => n + r.findings.filter((x) => x.startsWith('fault')).length, 0);
    console.log(`${f}: ${rows.length} boards, ${failed} refused, ${faults} checker faults`);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
