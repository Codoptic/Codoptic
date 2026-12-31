import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Board, Design, DesignElement } from '../../types';
import { createDesign, readDesign, storeAsset } from '../../store';
import { closeBrowser, drawBoard, openBrowser } from '../draw';

let state = '';
let browser: Browser | undefined;

beforeAll(async () => {
  state = await fs.mkdtemp(path.join(os.tmpdir(), 'codesign-pictures-'));
  process.env.CODOPTIC_STATE_DIR = state;
  browser = await openBrowser();
}, 60_000);

afterAll(async () => {
  await closeBrowser(browser);
  await fs.rm(state, { recursive: true, force: true });
});

function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgb[0];
    png.data[i + 1] = rgb[1];
    png.data[i + 2] = rgb[2];
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

function boardWith(design: Design, picture: DesignElement): Design {
  const board: Board = {
    id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844,
    root: { id: 'b1-root', tag: 'div', style: { background: '#ffffff' }, children: [picture] },
  };
  return { ...design, boards: [board] };
}

function pictureEl(assetId: string): DesignElement {
  return { id: 'pic', tag: 'img', style: { width: '200px', height: '200px', display: 'block' }, attrs: { src: `asset:${assetId}`, alt: 'Red' }, children: [] };
}

/** Counts the pixels of a PNG that are close to one colour. */
function countNear(bytes: Buffer, rgb: [number, number, number]): number {
  const png = PNG.sync.read(bytes);
  let n = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    if (Math.abs(png.data[i]! - rgb[0]) < 40 && Math.abs(png.data[i + 1]! - rgb[1]) < 40 && Math.abs(png.data[i + 2]! - rgb[2]) < 40) n++;
  }
  return n;
}

describe('drawBoard loads the design\'s own pictures from the store', () => {
  it('draws a stored picture without the caller passing any assets', async () => {
    const created = await createDesign({ title: 'Pictures', kind: 'screen' });
    const stored = await storeAsset(created.id, { bytes: solidPng(40, 40, [255, 0, 0]), ext: 'png', mime: 'image/png', name: 'red.png', w: 40, h: 40 });
    expect(stored).not.toBeNull();
    const design = (await readDesign(created.id)) as Design;
    const d = boardWith(design, pictureEl(stored!.assetId));
    const { png, missingPictures } = await drawBoard(d, 'b1', { browser, picture: true });
    expect(missingPictures).toEqual([]);
    expect(countNear(png!, [255, 0, 0])).toBeGreaterThan(5000);
  }, 60_000);

  it('reports a picture that cannot be loaded, instead of drawing it as a silent grey box', async () => {
    const created = await createDesign({ title: 'Missing', kind: 'screen' });
    const stored = await storeAsset(created.id, { bytes: solidPng(8, 8, [0, 0, 255]), ext: 'png', mime: 'image/png', name: 'blue.png', w: 8, h: 8 });
    const design = (await readDesign(created.id)) as Design;
    await fs.rm(path.join(state, 'designs', created.id, 'assets', `${stored!.assetId}.png`));
    const d = boardWith(design, pictureEl(stored!.assetId));
    const { missingPictures } = await drawBoard(d, 'b1', { browser });
    expect(missingPictures).toEqual([stored!.assetId]);
  }, 60_000);
});

describe('look-and-fix hands a picture that cannot be loaded to repair', () => {
  it('reports a missing picture as a fault on its board, not as a silent grey box', async () => {
    const { lookAndFix } = await import('../fix');
    const board: Board = { id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'b1-root', tag: 'div', style: {}, children: [pictureEl('aaaaaaaaaaaa')] } };
    const design = { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: { aaaaaaaaaaaa: { file: 'aaaaaaaaaaaa.png', mime: 'image/png', name: 'gone.png' } }, createdAt: 0, updatedAt: 0 } as Design;
    const seen: string[][] = [];
    const result = await lookAndFix({
      read: () => design,
      draw: async () => ({ board: 'b1', revision: 1, boxes: {}, missingPictures: ['aaaaaaaaaaaa'] }),
      askAgent: async ({ faults }) => {
        seen.push(faults.map((f) => f.rule));
        return { changed: false };
      },
    }, 'b1');
    expect(result.faults.map((f) => f.rule)).toContain('image');
    expect(seen[0]).toContain('image');
  });
});
