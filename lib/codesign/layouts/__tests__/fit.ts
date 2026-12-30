/**
 * Fit check at the widest font fallback. Every layout is drawn at its limit and over-limit text with the display face
 * set to Arial Black and the body face set to Verdana, the widest common fallbacks. Overflow, overlap, outside and covered
 * findings fail the run; font-availability notes are ignored here because the fallback is the point.
 * Usage: CODOPTIC_STATE_DIR=<temp> ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/fit.ts
 */
import os from 'node:os';
import path from 'node:path';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { themeById } from '../themes';
import { sampleContent } from './samples';

const WIDEST = { 'font-display': '"Arial Black", sans-serif', 'font-sans': 'Verdana, sans-serif' };
const FAILING = /overflow|overlap|outside|covered/;

async function main(): Promise<void> {
  const browser = await openBrowser();
  const failures: string[] = [];
  let drawn = 0;
  try {
    for (const layout of LAYOUTS) {
      for (const variant of ['limit', 'over2'] as const) {
        const size = layout.defaultSize;
        const theme = themeById(layout.family === 'phone' ? 'paper-mono' : 'harbour-cool')!;
        const fill = fillLayout(layout.id, { theme: theme.id, size, content: sampleContent(layout, variant, true, false) });
        if (!fill.ok) {
          failures.push(`${layout.id} ${variant}: ${fill.errors.join('; ')}`);
          continue;
        }
        const tokens = fill.tokens.map((t) => (t.name in WIDEST ? { ...t, value: WIDEST[t.name as keyof typeof WIDEST] } : { ...t }));
        const board: Board = { id: 'board', name: layout.id, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
        const design: Design = { ...newDesign('fit', `${layout.id}-${variant}`, 'empty', 0), boards: [board], tokens };
        const result = await drawBoard(design, 'board', { browser, picture: false, assets: {} });
        drawn += 1;
        const bad = checkDesign({ design, measured: [result.boxes], covers: { board: result.covers } }).filter((f) => FAILING.test(`${f.level} ${f.rule}`));
        for (const f of bad) failures.push(`${layout.id} ${variant}: ${f.rule}: ${f.text}`);
      }
    }
  } finally {
    await closeBrowser(browser);
  }
  console.log(`fit: ${drawn} boards drawn at the widest fallback, ${failures.length} failures`);
  for (const f of failures) console.log(f);
  void path; void os;
  if (failures.length) process.exitCode = 1;
}

void main();
