import { describe, expect, it } from 'vitest';
import { altFromName, checkPictureFile, pictureElement, pictureSize, targetBoard } from './picture';

describe('checkPictureFile', () => {
  it('accepts a PNG, JPEG, WebP, GIF or SVG picture of a sensible size', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']) {
      expect(checkPictureFile({ name: 'a', type, size: 1000 })).toBeNull();
    }
  });

  it('says in one plain sentence when the file is not a picture', () => {
    expect(checkPictureFile({ name: 'notes.pdf', type: 'application/pdf', size: 1000 })).toBe('That file is not a picture this design can use.');
  });

  it('says in one plain sentence when the picture is too large', () => {
    expect(checkPictureFile({ name: 'big.png', type: 'image/png', size: 11 * 1024 * 1024 })).toBe('That picture is larger than 10 MB.');
  });
});

describe('pictureSize', () => {
  it('keeps the picture at its own proportions', () => {
    expect(pictureSize({ w: 400, h: 200 }, 1440)).toEqual({ w: 400, h: 200 });
    expect(pictureSize({ w: 300, h: 600 }, 1440)).toEqual({ w: 300, h: 600 });
  });

  it('is no wider than half the board, and scales the height with it', () => {
    expect(pictureSize({ w: 2000, h: 1000 }, 1440)).toEqual({ w: 720, h: 360 });
  });

  it('uses a four by three frame when the size of the picture is not known', () => {
    expect(pictureSize(undefined, 1440)).toEqual({ w: 320, h: 240 });
  });
});

describe('altFromName', () => {
  it('turns the file name into plain words, without the extension', () => {
    expect(altFromName('team-photo_final.v2.jpg')).toBe('team photo final v2');
    expect(altFromName('logo.png')).toBe('logo');
    expect(altFromName('')).toBe('Picture');
  });
});

describe('pictureElement', () => {
  it('is an image of the stored picture, placed absolutely at its size, with its alt text', () => {
    const el = pictureElement('pic1', 'a1b2c3d4e5f6', 'logo', { w: 320, h: 240 }, { x: 10, y: 20 });
    expect(el).toMatchObject({ id: 'pic1', tag: 'img', children: [] });
    expect(el.attrs).toEqual({ src: 'asset:a1b2c3d4e5f6', alt: 'logo' });
    expect(el.style).toMatchObject({ position: 'absolute', left: '10px', top: '20px', width: '320px', height: '240px' });
  });
});

describe('targetBoard', () => {
  const boards = [
    { id: 'b1', page: 'p', x: 0, y: 0, w: 400, h: 300 },
    { id: 'b2', page: 'p', x: 500, y: 0, w: 400, h: 300 },
  ];
  it('takes the board under the pointer', () => {
    expect(targetBoard(boards, { x: 600, y: 100 }, { x: 0, y: 0 })?.id).toBe('b2');
  });
  it('takes the board in view when the pointer is over no board', () => {
    expect(targetBoard(boards, { x: 450, y: 100 }, { x: 50, y: 50 })?.id).toBe('b1');
    expect(targetBoard(boards, { x: 450, y: 100 }, { x: 900, y: 900 })).toBeNull();
  });
});
