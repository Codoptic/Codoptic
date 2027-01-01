import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { cleanPicture, cleanSvg } from '../clean';
import { snapshotOf } from '../owner';
import { buildSnapshot, cssHidden } from '../snapshot';

/** Stand-in data only. Every PLANTED word must stay on the Mac. */
const DESIGN = 'e'.repeat(16);
let state: string;
const el = (id: string, over: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'div', style: {}, children: [], ...over });

function design(assetFile: string): Design {
  const root = el('r1', {
    children: [
      el('ok', { tag: 'p', children: [{ text: 'Visible words' }] }),
      el('h1', { style: { display: 'none' }, children: [{ text: 'PLANTED-DISPLAY-NONE' }] }),
      el('h2', { style: { visibility: 'hidden' }, children: [{ text: 'PLANTED-VISIBILITY' }] }),
      el('h3', { style: { opacity: '0' }, children: [{ text: 'PLANTED-OPACITY' }] }),
      el('h4', { style: { position: 'absolute', left: '5000px', top: '10px', width: '100px', height: '20px' }, children: [{ text: 'PLANTED-OFFBOARD' }] }),
      el('pic', { tag: 'img', attrs: { src: 'asset:pic1', alt: 'PLANTED ORIGINAL NAME' }, children: [] }),
      el('pic2', { tag: 'img', attrs: { src: 'asset:pic1', alt: 'A bakery window' }, children: [] }),
      el('sh', { tag: 'span', style: { 'background-image': 'asset(pic1)' }, children: [] }),
    ],
  });
  const other = el('rO', { children: [{ text: 'PLANTED-OTHER-BOARD' }] });
  return {
    format: 1, id: DESIGN, title: 'Plan', revision: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], createdAt: 1, updatedAt: 1,
    states: { secretStateOfOtherBoard: 'PLANTED-FALCON', tab: 'prices' },
    boards: [
      { id: 'boardA', name: 'Home', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: { ...root, children: [...root.children, el('tabby', { tag: 'div', when: { state: 'tab', is: 'prices' }, children: [{ text: 'Prices' }] })] } as DesignElement },
      { id: 'boardB', name: 'Other', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: { ...other, children: [{ text: 'PLANTED-OTHER-BOARD' }] } as DesignElement, notes: 'x' },
    ],
    assets: { pic1: { file: assetFile, mime: 'image/jpeg', name: 'PLANTED-ORIGINAL-NAME.jpg', w: 20, h: 20 } },
  } as unknown as Design;
}

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-privacy-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('what the copy carries', () => {
  it('leaves out words the visitor cannot see: display none, hidden, transparent, off the frame', () => {
    const d = design('pic.jpg');
    const snap = buildSnapshot(d, ['boardA'], () => null);
    const text = JSON.stringify(snap);
    for (const word of ['PLANTED-DISPLAY-NONE', 'PLANTED-VISIBILITY', 'PLANTED-OPACITY', 'PLANTED-OFFBOARD']) expect(text, word).not.toContain(word);
    expect(text).toContain('Visible words');
  });

  it('drops alt text that is the file name an insert gave, and keeps a real description', () => {
    const snap = buildSnapshot(design('pic.jpg'), ['boardA'], () => null);
    const html = snap.boards[0]!.html;
    expect(html).not.toContain('PLANTED ORIGINAL NAME');
    expect(html).toContain('A bakery window');
  });

  it('sends only the states the chosen boards use, renumbered, and never the other board’s state name or value', () => {
    const snap = buildSnapshot(design('pic.jpg'), ['boardA'], () => null);
    const text = JSON.stringify(snap);
    expect(text).not.toContain('secretStateOfOtherBoard');
    expect(text).not.toContain('PLANTED-FALCON');
    expect(snap.states).toEqual([{ id: 's1', start: 'prices' }]);
  });

  it('cssHidden judges only what a style states plainly', () => {
    expect(cssHidden({ display: 'none' }, { w: 10, h: 10 })).toBe(true);
    expect(cssHidden({ position: 'absolute', left: '-300px', width: '100px' }, { w: 10, h: 10 })).toBe(true);
    expect(cssHidden({ position: 'absolute', left: '2px', top: '2px' }, { w: 10, h: 10 })).toBe(false);
    expect(cssHidden({ color: 'var(--colour-ink)' }, { w: 10, h: 10 })).toBe(false);
  });
});

describe('pictures leave with their pixels only', () => {
  it('re-encodes a JPEG with planted EXIF and the copy holds none of it', async () => {
    const planted = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#cc2200' } })
      .jpeg()
      .withExif({ IFD0: { Artist: 'PLANTED-ARTIST', ImageDescription: 'PLANTED-GPS-NOTE' }, IFD3: { GPSLatitudeRef: 'S' } })
      .toBuffer();
    expect(planted.toString('latin1')).toContain('PLANTED-ARTIST');
    const cleaned = await cleanPicture(planted, 'image/jpeg');
    expect(cleaned).not.toBeNull();
    expect(cleaned!.bytes.toString('latin1')).not.toContain('PLANTED');
    expect(cleaned!.bytes.toString('latin1')).not.toContain('Exif');
  });

  it('a WebP with planted EXIF is stripped too', async () => {
    const planted = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#00aa00' } })
      .webp()
      .withExif({ IFD0: { Copyright: 'PLANTED-COPYRIGHT' } })
      .toBuffer();
    const cleaned = await cleanPicture(planted, 'image/webp');
    expect(cleaned!.bytes.toString('latin1')).not.toContain('PLANTED');
  });

  it('SVG comments, metadata, title, description and editor data are removed', () => {
    const svg = '<?xml version="1.0"?><!DOCTYPE svg><!-- PLANTED-SVG-COMMENT --><svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.0" sodipodi:docname="PLANTED-FILE.svg"><metadata>PLANTED-META</metadata><title>PLANTED-TITLE</title><desc>PLANTED-DESC</desc><rect width="10" height="10"/></svg>';
    const cleaned = cleanSvg(Buffer.from(svg));
    expect(cleaned).not.toBeNull();
    const text = cleaned!.bytes.toString('utf8');
    for (const word of ['PLANTED', 'inkscape', 'sodipodi', '<?xml', 'DOCTYPE']) expect(text).not.toContain(word);
    expect(text).toContain('<rect');
  });

  it('a file that cannot be cleaned is left out of the copy, never sent as it is', async () => {
    const cleaned = await cleanPicture(Buffer.from('PLANTED-NOT-A-PICTURE'), 'image/jpeg');
    expect(cleaned).toBeNull();
  });

  it('the owner’s copy of a design holds no picture metadata (read from the copy itself)', async () => {
    const assets = path.join(state, 'designs', DESIGN, 'assets');
    mkdirSync(assets, { recursive: true });
    const jpeg = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#0044cc' } }).jpeg().withExif({ IFD0: { Artist: 'PLANTED-ARTIST' } }).toBuffer();
    writeFileSync(path.join(assets, 'pic.jpg'), jpeg);
    writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), JSON.stringify(design('pic.jpg')));
    const made = await snapshotOf(DESIGN, ['boardA']);
    expect(made.ok).toBe(true);
    const text = JSON.stringify(made.ok ? made.snapshot : {});
    expect(text).not.toContain('PLANTED-ARTIST');
    expect(text).not.toContain('PLANTED-ORIGINAL-NAME');
    expect(text).toContain('data:image/jpeg;base64,');
  });
});
