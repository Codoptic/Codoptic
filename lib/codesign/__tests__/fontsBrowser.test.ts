import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { drawBoard } from '../look/draw';
import { bundledFontUrls } from '../fonts-read';
import { previewDocument } from '../preview';
import type { Design, DesignElement } from '../types';

/** The bundled fonts in a real browser: the page draws them, and nothing in it asks the network for anything. */
const WORDS = 'Mmlliwgy0123 Codesign type test';

function designWith(family: string): Design {
  const text = (id: string): DesignElement => ({ id, tag: 'p', style: { 'font-family': family, 'font-size': '28px' }, children: [{ text: WORDS }] } as DesignElement);
  return {
    format: 1, id: 'd1', title: 'Type', revision: 1, pages: [{ id: 'p', name: 'P' }], notes: [], tweaks: [], states: {}, components: [], comments: [], createdAt: 0, updatedAt: 0,
    tokens: [{ name: 'font-body', value: family, kind: 'font', label: 'Font' }],
    assets: {},
    boards: [{ id: 'b', name: 'B', page: 'p', kind: 'screen', x: 0, y: 0, w: 640, h: 200, root: { id: 't', tag: 'div', style: {}, children: [text('t')] } }],
  } as unknown as Design;
}

describe('bundled fonts in a real browser', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
    page = await browser.newPage({ viewport: { width: 700, height: 300 } });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('draws Source Serif 4 from the bundled file, and the measured checks report that family', async () => {
    const design = designWith('"Source Serif 4", serif');
    const drawn = await drawBoard(design, 'b', { browser });
    expect(drawn.boxes.boxes.t?.font).toContain('Source Serif 4');
  });

  it('draws JetBrains Mono from the bundled file, and a family the design does not name is not bundled', async () => {
    const design = designWith('"JetBrains Mono", monospace');
    const drawn = await drawBoard(design, 'b', { browser });
    expect(drawn.boxes.boxes.t?.font).toContain('JetBrains Mono');
    const unknown = await drawBoard(designWith('"Codesign Absent Face", serif'), 'b', { browser });
    expect(unknown.boxes.boxes.t?.font).toBe('system fallback');
  });

  it('loads the used faces in the page and draws them at a width the fallback does not have', async () => {
    const design = designWith('"Source Serif 4", serif');
    const html = previewDocument(design, 'b', { assets: await bundledFontUrls(design) });
    const offNetwork: string[] = [];
    page.on('request', (request) => {
      if (!request.url().startsWith('data:') && !request.url().startsWith('about:')) offNetwork.push(request.url());
    });
    await page.setContent(html, { waitUntil: 'load' });
    const result = await page.evaluate(async (words) => {
      await document.fonts.ready;
      const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
      const span = document.createElement('span');
      span.style.cssText = 'font: 28px "Source Serif 4"; white-space: nowrap';
      span.textContent = words;
      document.body.appendChild(span);
      const bundled = span.getBoundingClientRect().width;
      span.style.font = '28px "Codesign Absent Face", serif';
      const fallback = span.getBoundingClientRect().width;
      return { loaded, bundled, fallback };
    }, WORDS);
    page.removeAllListeners('request');
    expect(result.loaded).toContain('Source Serif 4');
    expect(Math.abs(result.bundled - result.fallback)).toBeGreaterThan(1);
    expect(offNetwork).toEqual([]);
  });
});
