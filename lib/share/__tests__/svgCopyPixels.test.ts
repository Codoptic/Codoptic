// @vitest-environment node
/**
 * V11 point 2, proof: five drawings are drawn in Chromium twice, once as the design writes them and once as the shared copy
 * writes them, and the two pictures must be the same pixels. Set CODOPTIC_PICTURE_DIR to keep the pictures for a look.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { writeHtml } from '@/lib/codesign/html';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { buildDocument } from '../hiddenText';
import { buildSnapshot } from '../snapshot';

const el = (id: string, tag: DesignElement['tag'], attrs: Record<string, string> = {}, style: Record<string, string> = {}, children: DesignElement['children'] = []): DesignElement => ({ id, tag, style, attrs, children });
const SIZE = { w: 240, h: 160 };
const frame = (id: string, children: DesignElement[]) => el(id, 'div', {}, { width: `${SIZE.w}px`, height: `${SIZE.h}px`, background: '#ffffff', position: 'relative' }, children);

/**
 * Five drawings, each on its own board: an icon, a gradient, a group with a transform, text at x and y, and a clip path. The
 * design keeps no element id, so a url(#...) gradient or clip path draws nothing in the design or the copy; the solid shapes show the rest.
 */
const DRAWINGS: Array<[string, DesignElement]> = [
  ['icon', frame('r1', [el('i1', 'svg', { viewBox: '0 0 24 24', width: '120', height: '120' }, { position: 'absolute', left: '10px', top: '10px' }, [
    el('p1', 'path', { d: 'M12 2 L22 20 H2 Z', fill: '#e0245e', stroke: '#1d3557', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }),
    el('c1', 'circle', { cx: '12', cy: '14', r: '3', fill: '#ffffff', stroke: '#000000', 'stroke-width': '1' }),
  ])])],
  ['gradient', frame('r2', [el('g1', 'svg', { viewBox: '0 0 200 100', width: '200', height: '100' }, { position: 'absolute', left: '20px', top: '30px' }, [
    el('lg', 'linearGradient', {}, {}, [el('st1', 'stop', { offset: '0', 'stop-color': '#ff0000' }), el('st2', 'stop', { offset: '1', 'stop-color': '#0000ff', 'stop-opacity': '1' })]),
    el('gr', 'rect', { x: '0', y: '0', width: '200', height: '100', fill: 'url(#grad)' }),
    // A solid square beside it, so the drawing shows what the copy keeps even where a gradient cannot be reached.
    el('sq', 'rect', { x: '120', y: '20', width: '60', height: '60', fill: '#00aa00' }),
  ])])],
  ['group', frame('r3', [el('g3', 'svg', { viewBox: '0 0 200 120', width: '200', height: '120' }, { position: 'absolute', left: '20px', top: '20px' }, [
    el('gg', 'g', { transform: 'translate(40 20) rotate(15)' }, {}, [
      el('gr3', 'rect', { x: '0', y: '0', width: '60', height: '30', fill: '#2a9d8f', stroke: '#264653', 'stroke-width': '3', 'stroke-dasharray': '4 2', opacity: '0.8' }),
    ]),
    el('ln', 'line', { x1: '0', y1: '100', x2: '200', y2: '100', stroke: '#888888', 'stroke-width': '2' }),
  ])])],
  ['text', frame('r4', [el('t4', 'svg', { viewBox: '0 0 200 60', width: '200', height: '60' }, { position: 'absolute', left: '20px', top: '40px' }, [
    el('tx', 'text', { x: '10', y: '40', fill: '#222222' }, { 'font-size': '24px', 'font-family': 'sans-serif' }, [{ text: 'Hello' }]),
  ])])],
  ['clip', frame('r5', [el('k5', 'svg', { viewBox: '0 0 200 100', width: '200', height: '100' }, { position: 'absolute', left: '20px', top: '30px' }, [
    el('cp', 'clipPath', {}, {}, [el('cr', 'rect', { x: '0', y: '0', width: '100', height: '100' })]),
    el('ck', 'rect', { x: '0', y: '0', width: '200', height: '100', fill: '#0077cc', 'clip-path': 'url(#clip)' }),
  ])])],
];

function designOf(boards: Array<[string, DesignElement]>): Design {
  return {
    format: 1, id: 'e'.repeat(16), title: 'Drawings', revision: 1, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: boards.map(([name, root], i) => ({ id: `b${i}`, name, page: 'p', kind: 'screen', x: 0, y: 0, w: SIZE.w, h: SIZE.h, root })),
  } as unknown as Design;
}

let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function pictureOf(html: string, id: string): Promise<Buffer> {
  const page = await browser!.newPage({ viewport: { width: SIZE.w, height: SIZE.h } });
  try {
    await page.setContent(buildDocument({ id, html, play: {} }, [], ''), { waitUntil: 'load' });
    return await page.screenshot({ clip: { x: 0, y: 0, width: SIZE.w, height: SIZE.h } });
  } finally {
    await page.close();
  }
}

describe('a shared copy draws what the design draws', () => {
  const design = designOf(DRAWINGS);
  const snapshot = buildSnapshot(design, DRAWINGS.map((_, i) => `b${i}`), () => null, 1);
  const folder = process.env.CODOPTIC_PICTURE_DIR;

  DRAWINGS.forEach(([name, root], index) => {
    it(`${name}: the copy's picture is the same pixels as the design's`, async () => {
      const designHtml = writeHtml(root);
      const copyHtml = snapshot.boards[index]!.html;
      const fromDesign = await pictureOf(designHtml, `b${index}`);
      const fromCopy = await pictureOf(copyHtml, `b${index}`);
      if (folder) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(path.join(folder, `${name}-design.png`), fromDesign);
        writeFileSync(path.join(folder, `${name}-copy.png`), fromCopy);
      }
      expect(fromCopy.equals(fromDesign), `${name} differs`).toBe(true);
    });
  });
});
