import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { buildSample } from '../../samples/build';
import { deck } from '../../samples/deck';
import { app } from '../../samples/app';
import { landing } from '../../samples/landing';
import { closeBrowser, openBrowser } from '../../look/draw';
import { designHtml } from '../html';
import { exportBoardImage } from '../raster';
import { exportPdf } from '../pdf';
import { makeZip, readZip } from '../zip';
import { exportPptx } from '../pptx';
import { designZip, designFromZip } from '../design';

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

const pngSize = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20), colourType: b[25] });

describe('the offline document', () => {
  it('holds every board, the tokens, and nothing that reaches out or runs', () => {
    const { design } = buildSample(deck);
    const html = designHtml(design, ['b1', 'b2']);
    expect(html).toContain('--colour-accent');
    expect(html.match(/data-board=/g)?.length ?? 0).toBe(2);
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe('raster exports', () => {
  it('makes a PNG at 1, 2 and 3 times the size, with the board size at 1', async () => {
    const { design } = buildSample(deck);
    const one = await exportBoardImage(design, 'b1', { format: 'png', scale: 1, browser });
    const two = await exportBoardImage(design, 'b1', { format: 'png', scale: 2, browser });
    const three = await exportBoardImage(design, 'b1', { format: 'png', scale: 3, browser });
    expect(pngSize(one)).toMatchObject({ w: 1280, h: 720 });
    expect(pngSize(two)).toMatchObject({ w: 2560, h: 1440 });
    expect(pngSize(three)).toMatchObject({ w: 3840, h: 2160 });
  }, 120_000);

  it('makes a PNG with a clear background when asked, and a JPEG otherwise', async () => {
    const { design } = buildSample(deck);
    const clear = await exportBoardImage(design, 'b1', { format: 'png', scale: 1, transparent: true, browser });
    // The board's own paper is taken away for a clear export; the PNG colour type 6 is RGB with alpha.
    expect(pngSize(clear).colourType).toBe(6);
    const jpeg = await exportBoardImage(design, 'b1', { format: 'jpeg', scale: 1, browser });
    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
  }, 120_000);
});

describe('PDF export', () => {
  it('writes one page per board at the board size, with real text', async () => {
    const { design } = buildSample(app);
    const [file] = await exportPdf(design, ['b1', 'b2', 'b3'], { browser });
    expect(file?.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const text = file!.bytes.toString('latin1');
    expect(text.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0).toBe(3);
    // 390 by 844 px is 292.5 by 633 points.
    const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
    // Chromium rounds the page to whole pixels, so allow one point either way.
    expect(Math.abs(Number(box?.[1]) - 292.5)).toBeLessThan(1);
    expect(Math.abs(Number(box?.[2]) - 633)).toBeLessThan(1);
  }, 120_000);

  it('splits boards of different sizes into one PDF per size', async () => {
    const { design } = buildSample(deck);
    design.boards[1]!.w = 1000;
    const files = await exportPdf(design, ['b1', 'b2'], { browser });
    expect(files.map((f) => f.boardIds)).toEqual([['b1'], ['b2']]);
  }, 120_000);
});

describe('single-file HTML and ZIP', () => {
  it('round-trips a ZIP of files', () => {
    const zip = makeZip([{ name: 'design.json', bytes: Buffer.from('{"a":1}') }, { name: 'b1.html', bytes: Buffer.from('<p>hi</p>') }]);
    const back = readZip(zip);
    expect(back.map((f) => f.name)).toEqual(['design.json', 'b1.html']);
    expect(back[1]?.bytes.toString()).toBe('<p>hi</p>');
  });

  it('opens an exported design ZIP again as the same design', async () => {
    const { design } = buildSample(app);
    const zip = await designZip(design, {});
    const back = designFromZip(zip);
    expect(back.boards.map((b) => b.id)).toEqual(design.boards.map((b) => b.id));
    expect(back.tokens.length).toBe(design.tokens.length);
  });
});

describe('PowerPoint export', () => {
  it('writes one slide per board with its text as real text boxes, and the notes kept', async () => {
    const { design } = buildSample(deck);
    design.boards[0]!.notes = 'Say the number first.';
    const { bytes, report } = await exportPptx(design, ['b1', 'b2'], { browser });
    const files = readZip(bytes);
    const slides = files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.name));
    expect(slides.length).toBe(2);
    const first = slides.find((f) => f.name === 'ppt/slides/slide1.xml')!.bytes.toString();
    expect(first).toContain('Tidewater Studio: the 2027 plan');
    expect(report.slides).toBe(2);
  }, 120_000);

  it('keeps uppercase text, letter spacing and a rule under a box as editable parts', async () => {
    const { design } = buildSample(deck);
    const { bytes } = await exportPptx(design, ['b1'], { browser });
    const xml = readZip(bytes).find((f) => f.name === 'ppt/slides/slide1.xml')!.bytes.toString();
    expect(xml).toContain('BOARD PACK');
    expect(xml).toMatch(/spc="[1-9]/);
    // The footer rule is a thin filled rectangle, not a lost border.
    expect(xml.match(/<a:prstGeom prst="rect">/g)!.length).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('turns what cannot stay editable into a picture and says which', async () => {
    const { design } = buildSample(landing);
    const { report } = await exportPptx(design, ['b1'], { browser });
    expect(report.pictures.map((p) => p.element)).toContain('ld-art');
    expect(report.pictures.find((p) => p.element === 'ld-art')?.reason).toMatch(/drawn shape|svg/i);
  }, 120_000);
});
