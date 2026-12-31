/**
 * Empty page: a board drawn with its least content must not leave one band of empty height larger than its kind allows.
 * Every layout drawn with its least content in four themes must leave no band of empty height larger than its kind allows.
 * The faults the rule must catch are proved on fixed geometry in empty-page-faults.test.ts.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, Finding } from '../../types';
import { LAYOUTS, findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { SizeKey } from '../types';
import { sampleContent } from './samples';

/**
 * A theme may name a family that only the Mac has (Iowan Old Style, Helvetica Neue). On another computer it would draw in a
 * different face, with other widths. Each such first family is given a stand-in face here (a bundled serif for a serif stack,
 * a bundled sans otherwise), so other computers measure close to what the Mac does, whatever fonts they have.
 */
const SERIF_STAND_IN = '@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2';
const SANS_STAND_IN = '@fontsource/inter/files/inter-latin-400-normal.woff2';
const BUNDLED = ['inter', 'source serif 4', 'jetbrains mono'];

async function standInFaces(stacks: string[]): Promise<{ assets: Design['assets']; urls: Record<string, string> }> {
  const root = path.join(process.cwd(), 'node_modules');
  const assets: Design['assets'] = {};
  const urls: Record<string, string> = {};
  // The Mac has these families, so there the real faces are measured.
  if (process.platform === 'darwin') return { assets, urls };
  for (const stack of new Set(stacks)) {
    const family = (stack.split(',')[0] ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!family || BUNDLED.includes(family.toLowerCase())) continue;
    // A stack that ends in the generic serif is a serif one; sans-serif ends in a different word.
    const serif = /(^|,)\s*serif\s*$/i.test(stack);
    const file = serif ? SERIF_STAND_IN : SANS_STAND_IN;
    const id = `stand-in-${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    assets[id] = { file: file.split('/').pop()!, mime: 'font/woff2', name: family, family, ...(serif ? { weight: '200 900' } : { weight: '400' }) };
    urls[id] = `data:font/woff2;base64,${(await readFile(path.join(root, file))).toString('base64')}`;
  }
  return { assets, urls };
}

async function drawLeast(id: string, size: SizeKey, theme: string, browser: Browser | undefined) {
  const l = findLayout(id)!;
  const r = fillLayout(l.id, { theme, size, content: sampleContent(l, 'short', false, false) });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const stand = await standInFaces(r.tokens.filter((t) => t.kind === 'font').map((t) => t.value));
  const design: Design = { ...newDesign('empty-page', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })), assets: stand.assets };
  const drawn = await drawBoard(design, 'board', { browser, assets: stand.urls });
  return checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f: Finding) => f.rule === 'empty-page');
}

describe('empty page: every layout with least content, in four themes', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  const themes = THEMES.filter((_, i) => i % 6 === 0);
  for (const l of LAYOUTS) {
    for (const size of l.sizes) {
      for (const theme of themes) {
        it(`${l.id} at ${size} in ${theme.id} leaves no empty band`, async () => {
          const found = await drawLeast(l.id, size, theme.id, browser);
          expect(found.map((f) => f.text)).toEqual([]);
        }, 60_000);
      }
    }
  }
});
