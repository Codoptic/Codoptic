/**
 * Hard content for the nine phone screens, drawn in headless Chromium into the bench folder (phone-hard/):
 *   limit: every text at its longest allowed length;
 *   short: the fewest items, optional fields left out;
 *   japanese: the typical words replaced by Japanese of similar size.
 * Usage: ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/hard-phone.ts
 * Nothing is downloaded and no model is called.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { sampleContent } from './samples';

const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-layouts', 'phone-hard');
const JP = ['おはようございます', '日本語の見出し', 'ご注文番号', 'ありがとうございます', 'パン屋の予約', '明日の受け取り'];

function japanese(value: unknown, n = { i: 0 }): unknown {
  if (typeof value === 'string') return JP[n.i++ % JP.length];
  if (Array.isArray(value)) return value.map((v) => japanese(v, n));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'value' ? v : japanese(v, n)]));
  return value;
}

/** The sample picture is an image asset this script does not register, so the long variant draws its words without it. */
function withoutPicture(c: Record<string, unknown>): Record<string, unknown> {
  const { ph_detail_picture: _picture, ...rest } = c;
  return rest;
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const browser = await openBrowser();
  const lines: string[] = [];
  try {
    for (const layout of LAYOUTS.filter((l) => l.family === 'phone')) {
      const variants: Array<[string, Record<string, unknown>]> = [
        ['limit', withoutPicture(sampleContent(layout, 'limit', true, true) as Record<string, unknown>)],
        ['short', sampleContent(layout, 'typical', false, false) as Record<string, unknown>],
        ['japanese', japanese(sampleContent(layout, 'typical', true, false)) as Record<string, unknown>],
      ];
      for (const [label, content] of variants) {
        const fill = fillLayout(layout.id, { theme: 'harbour-cool', size: 'phone', content: content as never });
        if (!fill.ok) { lines.push(`${layout.id} ${label}: refused: ${fill.errors.join(' | ')}`); continue; }
        const board: Board = { id: 'board', name: layout.id, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
        const design: Design = { ...newDesign('hard', layout.id, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })) };
        const drawn = await drawBoard(design, 'board', { browser, picture: true });
        if (drawn.png) await writeFile(path.join(OUT, `${layout.id}__${label}.png`), drawn.png);
        const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f) => f.level === 'fault' && f.rule !== 'font');
        lines.push(`${layout.id} ${label}: ${faults.length} faults${faults.length ? ' - ' + faults.slice(0, 3).map((f) => f.text.slice(0, 60)).join(' | ') : ''}`);
      }
    }
  } finally {
    await closeBrowser(browser);
  }
  console.log(lines.join('\n'));
}

void main().catch((err) => { console.error(err); process.exitCode = 1; });
