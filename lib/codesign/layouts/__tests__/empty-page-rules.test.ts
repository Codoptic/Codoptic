/**
 * Empty page: a board drawn with its least content must not leave one band of empty height larger than its kind allows.
 * The first group proves the rule catches the faults seen in real boards (a dashboard with its lower part blank, a report
 * with a blank lower third, price rows far apart, a certificate with an empty middle, a phone screen with one number, a
 * story with an empty top half). The second group draws every layout with its least content in four themes.
 */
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

/** The faults named in the brief, each as the layout and size the bench drew it at. */
const TODAY_FAULTS: Array<{ id: string; size: SizeKey; why: string }> = [
  { id: 'dashboard-overview', size: 'screen', why: 'dashboard, bottom 40% blank' },
  { id: 'report-text', size: 'page', why: 'one-page report, bottom third blank' },
  { id: 'price-list', size: 'page', why: 'price list, rows 200 px apart' },
  { id: 'certificate-classic', size: 'page-landscape', why: 'certificate, empty middle and small name' },
  { id: 'phone-detail', size: 'phone', why: 'phone screen, one number then nothing' },
  { id: 'social-announce', size: 'story', why: 'story, top half empty' },
];

async function drawLeast(id: string, size: SizeKey, theme: string, browser: Browser | undefined) {
  const l = findLayout(id)!;
  const r = fillLayout(l.id, { theme, size, content: sampleContent(l, 'short', false, false) });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const design: Design = { ...newDesign('empty-page', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
  const drawn = await drawBoard(design, 'board', { browser });
  return checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f: Finding) => f.rule === 'empty-page');
}

describe('empty page: the rule catches today\u2019s faults', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const fault of TODAY_FAULTS) {
    it(`${fault.id} at ${fault.size} with least content is flagged (${fault.why})`, async () => {
      const found = await drawLeast(fault.id, fault.size, THEMES[0]!.id, browser);
      expect(found.length, fault.why).toBeGreaterThan(0);
    }, 60_000);
  }
});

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
