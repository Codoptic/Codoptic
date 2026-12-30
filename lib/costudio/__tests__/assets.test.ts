import { describe, expect, it } from 'vitest';
import { ASSET_LIMITS, checkAsset } from '../assets';

const bytes = (...xs: number[]) => Uint8Array.from(xs);
const ascii = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'));
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const png = concat(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), ascii('\0\0\0\rIHDR'), new Uint8Array(20));
const mp4 = concat(ascii('\0\0\0\x18ftypisom'), new Uint8Array(20));
const mov = concat(ascii('\0\0\0\x14ftypqt  '), new Uint8Array(20));
const m4a = concat(ascii('\0\0\0\x20ftypM4A '), new Uint8Array(20));
const wav = concat(ascii('RIFF'), new Uint8Array(4), ascii('WAVEfmt '), new Uint8Array(16));
const mp3 = concat(ascii('ID3'), new Uint8Array(20));
const webm = bytes(0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f);

describe('checkAsset', () => {
  it('takes pictures by their bytes: png, jpeg, webp, gif', () => {
    expect(checkAsset('picture', png)).toEqual({ ok: true, kind: 'picture', ext: 'png', mime: 'image/png' });
    expect(checkAsset('picture', concat(bytes(0xff, 0xd8, 0xff), new Uint8Array(10)))).toMatchObject({ ok: true, ext: 'jpg' });
  });

  it('refuses a picture that is really a clip, sound or text, whatever its name', () => {
    expect(checkAsset('picture', mp4)).toEqual({ ok: false, reason: 'That file is not a picture. Use a PNG, JPEG, WebP or GIF.' });
    expect(checkAsset('picture', ascii('hello'))).toMatchObject({ ok: false });
  });

  it('takes sound as mp3, m4a or wav, and clips as mp4, mov or webm', () => {
    expect(checkAsset('sound', mp3)).toMatchObject({ ok: true, ext: 'mp3', mime: 'audio/mpeg' });
    expect(checkAsset('sound', m4a)).toMatchObject({ ok: true, ext: 'm4a' });
    expect(checkAsset('sound', wav)).toMatchObject({ ok: true, ext: 'wav', mime: 'audio/wav' });
    expect(checkAsset('clip', mp4)).toMatchObject({ ok: true, ext: 'mp4', mime: 'video/mp4' });
    expect(checkAsset('clip', mov)).toMatchObject({ ok: true, ext: 'mov', mime: 'video/quicktime' });
    expect(checkAsset('clip', webm)).toMatchObject({ ok: true, ext: 'webm', mime: 'video/webm' });
    expect(checkAsset('clip', m4a)).toMatchObject({ ok: false });
  });

  it('refuses an empty file and one over its size limit, with the limit in the words', () => {
    expect(checkAsset('picture', new Uint8Array(0))).toMatchObject({ ok: false });
    const big = new Uint8Array(ASSET_LIMITS.picture + 1);
    big.set(png.subarray(0, 8));
    expect(checkAsset('picture', big)).toEqual({ ok: false, reason: 'A picture can be at most 10 MB.' });
  });
});
