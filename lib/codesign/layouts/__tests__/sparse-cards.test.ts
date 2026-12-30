/**
 * Sparse content: a layout drawn with only its required words must still look finished. Measured in Chromium, so the
 * sizes and positions are the ones a reader sees. Social boards: the words are set large, a group sits at the optical
 * centre, and a story keeps its words out of the top 14% and bottom 20% that the app covers. Slides: the figure or the
 * word is the slide, and a card grid with one card lets that card take the width.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, BoardBoxes, Design } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import type { SizeKey } from '../types';
import { sampleContent, type Variant } from './samples';

type Box = BoardBoxes['boxes'][string];

let browser: Browser | undefined;

async function measure(id: string, size: SizeKey, variant: Variant = 'short', withOptional = false, theme = 'paper-serif'): Promise<{ boxes: BoardBoxes['boxes']; w: number; h: number }> {
  const l = findLayout(id)!;
  const r = fillLayout(l.id, { theme, size, content: sampleContent(l, variant, withOptional, false) });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const board: Board = { id: 'board', name: l.id, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const design: Design = { ...newDesign('sparse', l.id, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
  const drawn = await drawBoard(design, 'board', { browser });
  return { boxes: drawn.boxes.boxes, w: r.w, h: r.h };
}

function box(boxes: BoardBoxes['boxes'], id: string): Box {
  const b = boxes[id];
  if (!b) throw new Error(`no measured box "${id}" in ${Object.keys(boxes).join(', ')}`);
  return b;
}

/** The vertical centre of a box as a share of the board height. */
function centreShare(b: Box, h: number): number {
  return (b.y + b.h / 2) / h;
}

beforeAll(async () => {
  browser = await openBrowser();
});
afterAll(async () => {
  await closeBrowser(browser);
});

describe('social: announcement with least content', () => {
  it.each(['square', 'upright', 'story'] as const)('sets the title at least 120 px on %s', async (size) => {
    const { boxes } = await measure('social-announce', size);
    expect(box(boxes, 'title').size).toBeGreaterThanOrEqual(120);
  }, 60_000);

  it('sets the title at least 72 px on the wide board', async () => {
    const { boxes } = await measure('social-announce', 'wide');
    expect(box(boxes, 'title').size).toBeGreaterThanOrEqual(72);
  }, 60_000);

  it('keeps every word of a story out of the top 14% and bottom 20%', async () => {
    for (const variant of ['short', 'limit'] as const) {
      const { boxes, h } = await measure('social-announce', 'story', variant, variant === 'limit');
      for (const [id, b] of Object.entries(boxes)) {
        if (!b.size || id === 'root') continue;
        expect(b.y, `${id} starts too high for ${variant}`).toBeGreaterThanOrEqual(h * 0.14);
        expect(b.y + b.h, `${id} ends too low for ${variant}`).toBeLessThanOrEqual(h * 0.8);
      }
    }
  }, 60_000);
});

describe('social: quote with least content', () => {
  it.each(['square', 'upright'] as const)('sets the quote at least 90 px on %s', async (size) => {
    const { boxes } = await measure('social-quote', size);
    expect(box(boxes, 'quote').size).toBeGreaterThanOrEqual(90);
  }, 60_000);

  it('sets the wide quote at the optical centre, large', async () => {
    const { boxes, h } = await measure('social-quote', 'wide');
    // The height is the limit here: the display padding counts, so the quote fills the board at about 90 px rather than overflowing at 120.
    expect(box(boxes, 'quote').size).toBeGreaterThanOrEqual(90);
    const share = centreShare(box(boxes, 'quote'), h);
    expect(share).toBeGreaterThanOrEqual(0.4);
    expect(share).toBeLessThanOrEqual(0.6);
  }, 60_000);

  it.each(['square', 'upright', 'story'] as const)('groups the quote at the optical centre on %s', async (size) => {
    const { boxes, h } = await measure('social-quote', size);
    const share = centreShare(box(boxes, 'quote'), h);
    expect(share).toBeGreaterThanOrEqual(0.4);
    expect(share).toBeLessThanOrEqual(0.56);
  }, 60_000);
});

describe('social: stat with least content', () => {
  it.each(['square', 'upright', 'story'] as const)('centres the figure on %s, not in the upper third', async (size) => {
    const { boxes, h } = await measure('social-stat', size);
    const share = centreShare(box(boxes, 'figure-value'), h);
    expect(share).toBeGreaterThanOrEqual(0.36);
    expect(share).toBeLessThanOrEqual(0.64);
  }, 60_000);

  it('gives the wide stat the full board when it has no note', async () => {
    const { boxes, w } = await measure('social-stat', 'wide');
    expect(box(boxes, 'figure-col').w).toBeGreaterThanOrEqual(w * 0.9);
  }, 60_000);
});

describe('social: tips with least content', () => {
  it.each(['square', 'upright', 'story'] as const)('sets the tip at least 120 px on %s', async (size) => {
    const { boxes } = await measure('social-tips', size);
    expect(box(boxes, 'tip').size).toBeGreaterThanOrEqual(120);
  }, 60_000);

  it('sets the tip at least 72 px on the wide board', async () => {
    const { boxes } = await measure('social-tips', 'wide');
    expect(box(boxes, 'tip').size).toBeGreaterThanOrEqual(72);
  }, 60_000);

  it('makes the step number the graphic on the square: a disc at least 300 px across', async () => {
    const { boxes } = await measure('social-tips', 'square');
    expect(box(boxes, 'numeral-disc').w).toBeGreaterThanOrEqual(300);
    expect(box(boxes, 'numeral').size).toBeGreaterThanOrEqual(180);
  }, 60_000);
});

describe('slides: sparse compositions', () => {
  it('sets the giant word at least 300 px, centred on the slide', async () => {
    const { boxes, h } = await measure('slide-giant-word', 'slide');
    expect(box(boxes, 'word').size).toBeGreaterThanOrEqual(300);
    const share = centreShare(box(boxes, 'word'), h);
    expect(share).toBeGreaterThanOrEqual(0.3);
    expect(share).toBeLessThanOrEqual(0.7);
  }, 60_000);

  it('lets a lone card in the card grid take the width', async () => {
    const { boxes, w } = await measure('slide-card-grid', 'slide');
    expect(box(boxes, 'card-large').w).toBeGreaterThanOrEqual(w * 0.85);
  }, 60_000);

  it('sets the dark metric figure at least 240 px', async () => {
    const { boxes } = await measure('slide-dark-metric', 'slide', 'short', false, 'night-ink');
    expect(box(boxes, 'figure-value').size).toBeGreaterThanOrEqual(240);
  }, 60_000);
});
