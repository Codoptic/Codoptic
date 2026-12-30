import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { closeBrowser, openBrowser, settlePage } from '../../look/draw';
import { buildSample } from '../../samples/build';
import { SAMPLES } from '../../samples';
import { designHtml } from '../html';
import { reflowCss } from '../reflow';
import { previewDocument } from '../../preview';
import type { Design, DesignElement } from '../../types';

/**
 * A browser measurement of the web pages on phone and tablet widths: no word is split over two lines, nothing runs
 * sideways, body text is at least 16 px and links and buttons are at least 44 px high. It runs the export and the
 * presenter's frame, which is the same page with the same phone rules.
 */
const WIDTHS = [320, 390, 768];

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

/** Runs in the page: every word, every text size, every target. CJK text may break between characters, so it is skipped. */
function measure() {
  const vw = document.documentElement.clientWidth;
  const report = {
    splits: [] as string[],
    outside: [] as string[],
    small: [] as string[],
    lowTargets: [] as string[],
    scrollWidth: document.documentElement.scrollWidth,
    viewport: vw,
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const text = n.textContent ?? '';
    const el = n.parentElement;
    if (!el || !text.trim()) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (parseFloat(cs.fontSize) < 16) report.small.push(`${text.trim().slice(0, 30)} ${cs.fontSize}`);
    for (const m of text.matchAll(/\S+/g)) {
      const word = m[0];
      if (/[\u3000-\u9fff\uff00-\uffef]/.test(word)) continue;
      // A line may break after a hyphen in a compound such as "twelve-month"; each part must stay on one line.
      let offset = 0;
      for (const part of word.split(/(?<=-)/)) {
        const r = document.createRange();
        r.setStart(n, m.index! + offset);
        r.setEnd(n, m.index! + offset + part.length);
        offset += part.length;
        const rects = Array.from(r.getClientRects()).filter((b) => b.width > 0 && b.height > 0);
        if (new Set(rects.map((b) => Math.round(b.top))).size > 1) report.splits.push(part);
        if (rects.some((b) => b.right > vw + 0.5)) report.outside.push(part);
      }
    }
  }
  for (const a of Array.from(document.querySelectorAll('a, button'))) {
    const box = a.getBoundingClientRect();
    if (box.width === 0) continue;
    if (box.height < 44) report.lowTargets.push(`${(a.textContent ?? '').trim().slice(0, 30)} ${Math.round(box.height)}px`);
  }
  return report;
}

async function measureAt(page: Page, html: string, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.setContent(html, { waitUntil: 'load' });
  await settlePage(page);
  return page.evaluate(measure);
}

/** Puts plain text into the element with this id, so the test can add a very long word or Japanese text. */
function setText(el: DesignElement, id: string, text: string): void {
  if (el.id === id) el.children = [{ text }];
  for (const c of el.children) if ('tag' in c) setText(c, id, text);
}

const landing = buildSample(SAMPLES.find((s) => s.id === 'landing')!).design;
const webSamples: Array<[string, Design]> = SAMPLES.filter((s) => buildSample(s).design.boards.some((b) => b.fluid)).map((s) => [s.id, buildSample(s).design]);

function stressDesign(): Design {
  const d: Design = JSON.parse(JSON.stringify(landing));
  const board = d.boards[0]!;
  setText(board.root, 'ld-lede', 'Antidisestablishmentarianism is a very long word in this sentence.');
  setText(board.root, 'ld-s1l', '日本語の段落は文字の途中で折り返せます。長い文章でも確認します。');
  return d;
}

describe('web pages on a phone and a tablet', () => {
  for (const [id, design] of [...webSamples, ['stress: long word and Japanese', stressDesign()] as const]) {
    for (const width of WIDTHS) {
      it(`${id} at ${width} px: no split word, no sideways scroll, text 16 px, targets 44 px`, async () => {
        const page = await browser!.newPage({ deviceScaleFactor: 1 });
        try {
          const html = designHtml(design, design.boards.filter((b) => b.fluid).map((b) => b.id));
          const r = await measureAt(page, html, width);
          expect(r.splits, JSON.stringify(r)).toEqual([]);
          expect(r.outside, JSON.stringify(r)).toEqual([]);
          expect(r.scrollWidth).toBeLessThanOrEqual(r.viewport);
          expect(r.small, JSON.stringify(r)).toEqual([]);
          expect(r.lowTargets, JSON.stringify(r)).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }

  for (const width of WIDTHS) {
    it(`the presenter's frame for the landing page at ${width} px is the same: no split word, no sideways scroll`, async () => {
      const page = await browser!.newPage({ deviceScaleFactor: 1 });
      try {
        const board = landing.boards[0]!;
        const html = previewDocument(landing, board.id).replace('</head>', `<style>html, body { background: transparent; }${reflowCss('body', board.root)}</style></head>`);
        const r = await measureAt(page, html, width);
        expect(r.splits, JSON.stringify(r)).toEqual([]);
        expect(r.scrollWidth).toBeLessThanOrEqual(r.viewport);
        expect(r.small, JSON.stringify(r)).toEqual([]);
        expect(r.lowTargets, JSON.stringify(r)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
