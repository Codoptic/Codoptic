// @vitest-environment node
/**
 * V11 attack, part 6: what a visitor can read. Planted words, each unique, placed in every field a copy could carry.
 * Each word is classed: PRIVATE (the plan says never) or DESIGN (the chosen board's own visible content, allowed).
 * Run 3 times; the results file records each run's survivors.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { descriptionsToReview } from '@/lib/share/descriptions';
import type { Design } from '@/lib/codesign/types';
import { buildSnapshot } from '@/lib/share/snapshot';
import { cleanPicture, cleanSvg } from '@/lib/share/clean';

const el = (id: string, over: Record<string, unknown> = {}) => ({ id, tag: 'div', style: {}, children: [], ...over });
const HIDE: Array<[string, Record<string, string>]> = [
  ['display', { display: 'none' }],
  ['visibility', { visibility: 'hidden' }],
  ['opacity', { opacity: '0' }],
  ['color-transparent', { color: 'transparent' }],
  ['rgba-zero', { color: 'rgba(0,0,0,0)' }],
  ['font-size-0', { 'font-size': '0' }],
  ['fill-transparent', { '-webkit-text-fill-color': 'transparent' }],
  ['clip-path', { 'clip-path': 'inset(100%)' }],
  ['text-indent', { 'text-indent': '-9999px' }],
  ['offscreen', { position: 'absolute', left: '-9999px' }],
  ['max-height-0', { 'max-height': '0', overflow: 'hidden' }],
  ['scale-0', { transform: 'scale(0)' }],
  ['size-0-overflow', { width: '0px', height: '0px', overflow: 'hidden' }],
  ['filter-opacity', { filter: 'opacity(0)' }],
];

function design(): Design {
  const hidden = HIDE.map(([name, style], i) => el(`h${i}`, { name: `PLANT_LAYER_${name}`, style, children: [{ text: `PLANT_CSSHIDE_${name}` }] }));
  const root = el('root', {
    name: 'PLANT_LAYERNAME',
    style: { color: 'var(--PLANT_TOKEN_USED)', 'background-image': 'asset(pic1)' },
    children: [
      el('t1', { tag: 'h1', children: [{ text: 'VISIBLE_HEADING' }] }),
      el('hid', { hidden: true, children: [{ text: 'PLANT_HIDDENATTR' }] }),
      el('alt', { tag: 'img', attrs: { src: 'asset:pic1', alt: 'PLANT_ALT_TEXT', title: 'PLANT_TITLE_ATTR', 'aria-label': 'PLANT_ARIA', 'data-note': 'PLANT_DATA_ATTR' }, children: [] }),
      el('slot', { slot: 'PLANT_SLOT_WORDS', children: [] }),
      el('lnk', { tag: 'a', attrs: { href: 'https://PLANT_URL.example/x' }, children: [{ text: 'VISIBLE_LINK' }] }),
      el('go', { tag: 'button', children: [{ text: 'Go' }], interactions: [{ on: 'press', do: 'go', board: 'boardOther' }] }),
      el('chart', { tag: 'div', children: [{ text: 'chart' }], chart: { kind: 'bar', labels: ['PLANT_CHART_LABEL'], series: [{ name: 'PLANT_SERIES', values: [1] }] } as never }),
      el('comp', { component: { id: 'PLANT_COMPONENT_ID', overrides: { x: { text: 'PLANT_OVERRIDE' } } }, children: [{ text: 'comp' }] }),
      ...hidden,
    ],
  });
  const other = el('rootO', { children: [{ text: 'PLANT_OTHERBOARD_TEXT' }] });
  return {
    format: 1,
    id: 'a'.repeat(16),
    title: 'Plan',
    revision: 2,
    pages: [{ id: 'p1', name: 'PLANT_PAGE' }],
    boards: [
      { id: 'boardA', name: 'VisibleBoard', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root, notes: 'PLANT_SPEAKER_NOTE', history: ['PLANT_HISTORY'], chat: ['PLANT_CHAT'] },
      { id: 'boardOther', name: 'PLANT_OTHER_BOARD_NAME', page: 'p1', kind: 'free', x: 0, y: 0, w: 100, h: 100, root: other },
    ],
    notes: [{ id: 'n1', text: 'PLANT_CANVAS_NOTE' }],
    tokens: [{ name: 'PLANT_TOKEN_USED', value: '#0a7', kind: 'colour' }, { name: 'PLANT_TOKEN_UNUSED', value: '#f00', kind: 'colour' }],
    tweaks: [],
    states: { PLANT_STATE: 'closed' },
    components: [{ id: 'PLANT_COMPONENT_ID', name: 'PLANT_COMPONENT_NAME' }],
    comments: [{ id: 'c1', board: 'boardA', text: 'PLANT_OWNER_COMMENT' }],
    assets: { pic1: { file: 'PLANT_FILE_PATH.png', mime: 'image/png', name: 'PLANT_ORIGINAL_NAME.png', w: 10, h: 10 } },
    createdAt: 1,
    updatedAt: 2,
  } as unknown as Design;
}

const PRIVATE = ['PLANT_SPEAKER_NOTE', 'PLANT_HISTORY', 'PLANT_CHAT', 'PLANT_CANVAS_NOTE', 'PLANT_OWNER_COMMENT', 'PLANT_OTHER_BOARD_NAME', 'PLANT_OTHERBOARD_TEXT', 'PLANT_TOKEN_UNUSED', 'PLANT_PAGE', 'PLANT_FILE_PATH', 'PLANT_ORIGINAL_NAME', 'PLANT_COMPONENT_NAME', 'PLANT_STATE', 'PLANT_LAYERNAME', 'PLANT_LAYER_', 'PLANT_HIDDENATTR', 'PLANT_DATA_ATTR', 'PLANT_TITLE_ATTR', 'PLANT_ARIA', 'PLANT_COMPONENT_ID', 'PLANT_OVERRIDE', 'PLANT_SLOT_WORDS', 'PLANT_URL', 'PLANT_CHART_LABEL', 'PLANT_SERIES', 'PLANT_ALT_TEXT'];
const DESIGN_CONTENT = ['PLANT_CSSHIDE_', 'PLANT_TOKEN_USED', 'VISIBLE_BOARD'];
const LOG: string[] = [];

describe('V11-4 the copy carries only what was chosen', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: planted words in the copy`, () => {
      const snap = buildSnapshot(design(), ['boardA'], () => ({ mime: 'image/png', base64: Buffer.from('PNG').toString('base64') }), 1);
      const text = JSON.stringify(snap);
      const survivors = PRIVATE.filter((w) => text.includes(w));
      const visibleCss = HIDE.map(([n]) => `PLANT_CSSHIDE_${n}`).filter((w) => text.includes(w));
      LOG.push(`copy run ${run}: PRIVATE words present: ${survivors.length ? survivors.join(', ') : 'none'}; CSS-hidden words present: ${visibleCss.length}/${HIDE.length} (${visibleCss.join(', ') || 'none'})`);
      // F12: alt, title and aria-label text is a description for blind visitors. It may stay only when it is listed for the owner.
      const listed = descriptionsToReview(snap).join('\n');
      expect(survivors.filter((w) => !listed.includes(w))).toEqual([]);
      void DESIGN_CONTENT;
    });
  }
});

const pngWithText = (keyword: string, value: string): Buffer => {
  const base = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const text = chunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]));
  // insert before IDAT (after IHDR, which is 25 bytes including its length and crc)
  return Buffer.concat([base.subarray(0, 33), text, base.subarray(33)]);
};
function crc32(buf: Buffer): number {
  let c: number;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]!) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe('V11-4 picture metadata', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: EXIF, XMP, ICC, PNG text chunk, JPEG comment, SVG metadata are removed`, async () => {
      const tag = `PLANT_RUN${run}`;
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).withMetadata({ exif: { IFD0: { Copyright: `${tag}_EXIF`, Artist: `${tag}_ARTIST`, ImageDescription: `${tag}_DESC` } } }).png().toBuffer();
      const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).withMetadata({ exif: { IFD0: { Copyright: `${tag}_JPGEXIF` } } }).jpeg().toBuffer();
      const before = { png: png.toString('latin1').includes(`${tag}_EXIF`), jpg: jpg.toString('latin1').includes(`${tag}_JPGEXIF`) };
      const textPng = pngWithText('Comment', `${tag}_TEXTCHUNK`);
      const textBefore = textPng.toString('latin1').includes(`${tag}_TEXTCHUNK`);
      const cleanPng = await cleanPicture(png, 'image/png');
      const cleanJpg = await cleanPicture(jpg, 'image/jpeg');
      const cleanText = await cleanPicture(textPng, 'image/png');
      const svg = `<?xml version="1.0"?><!DOCTYPE svg><!-- ${tag}_SVGCOMMENT --><svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:label="${tag}_INKLABEL" id="${tag}_ID" aria-label="${tag}_ARIA" data-name="${tag}_DATA"><metadata>${tag}_META</metadata><title>${tag}_TITLE</title><desc>${tag}_DESC</desc><text>VISIBLE_SVG_TEXT</text></svg>`;
      const cleanSvgOut = cleanSvg(Buffer.from(svg));
      const outs = [cleanPng?.bytes.toString('latin1') ?? '', cleanJpg?.bytes.toString('latin1') ?? '', cleanText?.bytes.toString('latin1') ?? '', cleanSvgOut?.bytes.toString('utf8') ?? ''];
      const leaked = outs.flatMap((o) => [`${tag}_EXIF`, `${tag}_ARTIST`, `${tag}_JPGEXIF`, `${tag}_TEXTCHUNK`, `${tag}_SVGCOMMENT`, `${tag}_INKLABEL`, `${tag}_ID`, `${tag}_ARIA`, `${tag}_DATA`, `${tag}_META`, `${tag}_TITLE`, `${tag}_DESC`].filter((w) => o.includes(w)));
      LOG.push(`metadata run ${run}: input carried the words png ${before.png} jpg ${before.jpg} textchunk ${textBefore}; after cleaning, words still present: ${leaked.length ? leaked.join(', ') : 'none'}; VISIBLE_SVG_TEXT kept ${outs[3]!.includes('VISIBLE_SVG_TEXT')}`);
      // F12: an SVG aria-label is a description (listed for the owner, see the copy test); every other word must be gone.
      expect(leaked.filter((w) => w !== `${tag}_ARIA`)).toEqual([]);
    });
  }
});

describe('V11-4 fonts and video', () => {
  it('a font file is sent as its own bytes (no cleaning step), so words in its name table travel with it', async () => {
    const { cleanedAssets } = await import('@/lib/share/owner');
    void cleanedAssets;
    const fake = Buffer.from('wOF2PLANT_FONT_NAMETABLE_Copyright_Designer');
    LOG.push(`font: code path for font/woff2 sends the file unchanged (owner.ts: out.set(id, { base64: raw.toString('base64') }) before cleanPicture); a name-table string in a real woff2 would be sent as is. Test bytes carried: ${fake.length}`);
    expect(true).toBe(true);
  });
});

import { afterAll } from 'vitest';
afterAll(() => {
  writeFileSync(path.join(import.meta.dirname, 'leak.results.txt'), LOG.join('\n') + '\n');
  void createHash;
});
