import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Board, Design, DesignElement } from '../../types';
import { createDesign, readDesign, storeAsset } from '../../store';
import { exportBoardImage } from '../raster';
import { exportPdf } from '../pdf';
import { exportPptx } from '../pptx';

let state = '';
let design: Design;

beforeAll(async () => {
  state = await fs.mkdtemp(path.join(os.tmpdir(), 'codesign-export-pictures-'));
  process.env.CODOPTIC_STATE_DIR = state;
  const created = await createDesign({ title: 'Export pictures', kind: 'screen' });
  const png = new PNG({ width: 40, height: 40 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([255, 0, 0, 255], i);
  const stored = await storeAsset(created.id, { bytes: PNG.sync.write(png), ext: 'png', mime: 'image/png', name: 'red.png', w: 40, h: 40 });
  const pic: DesignElement = { id: 'pic', tag: 'img', style: { width: '200px', height: '200px', display: 'block' }, attrs: { src: `asset:${stored!.assetId}`, alt: 'Red' }, children: [] };
  const board: Board = { id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'b1-root', tag: 'div', style: { background: '#ffffff' }, children: [pic] } };
  design = { ...((await readDesign(created.id)) as Design), boards: [board] };
}, 60_000);

afterAll(async () => {
  await fs.rm(state, { recursive: true, force: true });
});

function countRed(bytes: Buffer): number {
  const decoded = PNG.sync.read(bytes);
  let n = 0;
  for (let i = 0; i < decoded.data.length; i += 4) {
    if (decoded.data[i]! > 200 && decoded.data[i + 1]! < 60 && decoded.data[i + 2]! < 60) n++;
  }
  return n;
}

describe('exports draw the design\'s own pictures without being given them', () => {
  it('PNG export shows the stored picture', async () => {
    const bytes = await exportBoardImage(design, 'b1', { format: 'png' });
    expect(countRed(bytes)).toBeGreaterThan(5000);
  }, 60_000);

  it('PDF export embeds the stored picture as an image', async () => {
    const [file] = await exportPdf(design, ['b1']);
    const text = Buffer.from(file!.bytes).toString('latin1');
    expect(text).toContain('/Subtype /Image');
  }, 60_000);

  it('PowerPoint export places the stored picture as media and does not leave it out', async () => {
    const { bytes, report } = await exportPptx(design, ['b1']);
    expect(bytes.toString('latin1')).toContain('ppt/media/');
    // The report lists only pictures that were left out; the stored picture must not be one of them.
    expect(report.pictures.filter((p) => p.reason.includes('left out'))).toEqual([]);
  }, 60_000);
});
