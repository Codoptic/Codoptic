import { describe, expect, it } from 'vitest';
import { cleanSvg, limitFor, parsePictureInsert, sniffAsset } from '../assets';

const bytes = (...xs: number[]) => Uint8Array.from(xs);
const pngHeader = (w: number, h: number) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255]), Buffer.alloc(20)]);

describe('sniffAsset: checks the bytes', () => {
  it('recognises each allowed kind by its signature and reads a PNG size', () => {
    expect(sniffAsset(new Uint8Array(pngHeader(300, 200)))).toMatchObject({ kind: 'image', mime: 'image/png', w: 300, h: 200 });
    expect(sniffAsset(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toMatchObject({ kind: 'image', mime: 'image/jpeg' });
    expect(sniffAsset(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toMatchObject({ kind: 'image', mime: 'image/webp' });
    expect(sniffAsset(Buffer.from('GIF89a\x10\x00\x20\x00'))).toMatchObject({ kind: 'image', mime: 'image/gif', w: 16, h: 32 });
    expect(sniffAsset(Buffer.from('wOF2\0\0'))).toMatchObject({ kind: 'font', mime: 'font/woff2' });
    expect(sniffAsset(Buffer.from('\0\0\0\x18ftypmp42'))).toMatchObject({ kind: 'video', mime: 'video/mp4' });
    expect(sniffAsset(Buffer.from('<?xml version="1.0"?><svg viewBox="0 0 1 1"></svg>'))).toMatchObject({ kind: 'svg' });
  });

  it('refuses a file whose name says picture but whose bytes do not', () => {
    expect(sniffAsset(Buffer.from('<html><script>x()</script></html>'))).toBeNull();
    expect(sniffAsset(Buffer.from('MZ\x90\x00executable'))).toBeNull();
  });

  it('has size limits per kind', () => {
    expect(limitFor('image')).toBe(10 * 1024 * 1024);
    expect(limitFor('video')).toBe(50 * 1024 * 1024);
  });
});

describe('cleanSvg', () => {
  it('drops scripts, handlers and outside references, and keeps the shapes', () => {
    const { svg, dropped } = cleanSvg('<svg viewBox="0 0 10 10" onload="x()"><script>x()</script><rect width="5" height="5" fill="red"/><image href="https://x.test/a.png"/></svg>');
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('<rect');
    expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', '')).not.toMatch(/script|onload|https?:|data-cid/i);
    expect(dropped).toBeGreaterThan(0);
  });

  it('refuses a file that is not an SVG', () => {
    expect(() => cleanSvg('<div>not svg</div>')).toThrow(/not an SVG/);
  });
});

describe('parsePictureInsert: the place a picture is put, sent with it', () => {
  const assetId = 'a1b2c3d4e5f6';
  const element = { id: 'pic1', tag: 'img', style: { position: 'absolute', left: '0px', top: '0px' }, attrs: { src: `asset:${assetId}`, alt: 'logo' }, children: [] };
  const good = JSON.stringify({ board: 'bd1', at: { parent: 'root1', index: 2 }, element });

  it('reads one insert of an image that points at the picture being stored', () => {
    expect(parsePictureInsert(good, assetId)).toEqual([{ op: 'insert', board: 'bd1', at: { parent: 'root1', index: 2 }, element }]);
  });

  it('refuses a missing place, another kind of element, or a picture that is not the one stored', () => {
    expect(parsePictureInsert(undefined, assetId)).toEqual([]);
    expect(() => parsePictureInsert('not json', assetId)).toThrow(/place/);
    expect(() => parsePictureInsert(JSON.stringify({ board: 'bd1', at: { parent: 'r' }, element: { ...element, tag: 'div' } }), assetId)).toThrow(/picture/);
    expect(() => parsePictureInsert(JSON.stringify({ board: 'bd1', at: { parent: 'r' }, element: { ...element, attrs: { src: 'asset:bbbbbbbbbbbb' } } }), assetId)).toThrow(/picture/);
    expect(() => parsePictureInsert(JSON.stringify({ at: { parent: 'r' }, element }), assetId)).toThrow(/place/);
  });
});
