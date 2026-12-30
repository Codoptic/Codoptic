/**
 * Words that run past the edge of their card. A card that is too short for its words cuts them off or sits them on the edge,
 * even when the words fit their own box. The check must catch it, and must pass a card that holds its words.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import type { Board, Design, DesignElement, DesignNode } from '../../types';
import { closeBrowser, drawBoard, openBrowser } from '../draw';

const txt = (text: string): DesignNode => ({ text });

function cardDesign(cardHeight: number): Design {
  const caption: DesignElement = {
    id: 'caption', tag: 'p', children: [txt('Sales by month, this year and last, with the second series shown as a dashed line')],
    style: { 'font-size': '16px', 'line-height': '1.3', margin: '0', color: '#111111', width: '200px' },
  };
  const card: DesignElement = { id: 'card', tag: 'div', children: [caption], style: { background: '#f4f4f4', padding: '24px', height: `${cardHeight}px`, 'box-sizing': 'border-box' } };
  const root: DesignElement = { id: 'root', tag: 'div', children: [card], style: { background: '#ffffff', padding: '24px', 'box-sizing': 'border-box' } };
  const board: Board = { id: 'b1', name: 'Card', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root };
  return { format: 1, id: 'd1', title: 'Card', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

async function clippedFaults(design: Design): Promise<string[]> {
  const drawn = await drawBoard(design, 'b1', { browser });
  return checkDesign({ design, measured: [drawn.boxes], covers: { b1: drawn.covers } })
    .filter((f) => f.rule === 'clipped' && f.level === 'fault')
    .map((f) => `${f.element}: ${f.text}`);
}

describe('words past the edge of their card', () => {
  it('flags words that run past the bottom of a card too short for them', async () => {
    const faults = await clippedFaults(cardDesign(60));
    expect(faults.length).toBe(1);
    expect(faults[0]).toMatch(/^caption: /);
  }, 60_000);

  it('passes words that sit inside a card tall enough for them', async () => {
    expect(await clippedFaults(cardDesign(200))).toEqual([]);
  }, 60_000);
});
