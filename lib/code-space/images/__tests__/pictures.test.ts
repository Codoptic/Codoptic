// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  PICTURE_MAX_BYTES,
  PicturesSchema,
  PictureUploadSchema,
  pictureOmittedNote,
  sniffPictureType,
  withoutUserPictures,
} from '../pictures';
import { requestProblem } from '@/lib/security/requestProblem';
import { AgentRuntimeRequestSchema } from '../../runtime/run/schemas';

const b64 = (bytes: Buffer) => bytes.toString('base64');
const PNG = b64(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]));
const JPEG = b64(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]));
const GIF = b64(Buffer.from('GIF89a' + '\0'.repeat(16), 'binary'));
const WEBP = b64(Buffer.from('RIFF\0\0\0\0WEBPVP8 ' + '\0'.repeat(8), 'binary'));
const SVG = b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));

describe('sniffPictureType', () => {
  it('reads PNG, JPEG, GIF and WebP from the first bytes', () => {
    expect(sniffPictureType(Buffer.from(PNG, 'base64'))).toBe('image/png');
    expect(sniffPictureType(Buffer.from(JPEG, 'base64'))).toBe('image/jpeg');
    expect(sniffPictureType(Buffer.from(GIF, 'base64'))).toBe('image/gif');
    expect(sniffPictureType(Buffer.from(WEBP, 'base64'))).toBe('image/webp');
  });

  it('refuses SVG and anything without a known signature, even when it names an image type', () => {
    expect(sniffPictureType(Buffer.from(SVG, 'base64'))).toBeNull();
    expect(sniffPictureType(Buffer.from('plain text file, not a picture at all'))).toBeNull();
    expect(sniffPictureType(new Uint8Array())).toBeNull();
  });
});

describe('PictureUploadSchema', () => {
  it('says a picture is too large, or that there are too many, in words', () => {
    const large = PicturesSchema.safeParse([{ data: 'A'.repeat(4 * Math.ceil((PICTURE_MAX_BYTES + 600_000) / 3)) }]);
    expect(large.success ? '' : requestProblem(large.error)).toBe('A picture is too large after shrinking. Use a smaller picture.');
    const many = PicturesSchema.safeParse(Array.from({ length: 6 }, () => ({ data: PNG })));
    expect(many.success ? '' : requestProblem(many.error)).toBe('Attach at most 5 pictures to one message.');
  });

  it('takes the type from the bytes, not from the claimed type', () => {
    const parsed = PictureUploadSchema.safeParse({ name: 'shot.jpg', mediaType: 'image/jpeg', data: PNG });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ mediaType: 'image/png', data: PNG });
  });

  it('refuses an SVG even when it is claimed to be a PNG', () => {
    expect(PictureUploadSchema.safeParse({ name: 'x.png', mediaType: 'image/png', data: SVG }).success).toBe(false);
  });

  it('refuses a data URL prefix, whitespace and a length that is not whole base64 groups', () => {
    expect(PictureUploadSchema.safeParse({ data: `data:image/png;base64,${PNG}` }).success).toBe(false);
    expect(PictureUploadSchema.safeParse({ data: `${PNG.slice(0, 8)} ${PNG.slice(8)}` }).success).toBe(false);
    expect(PictureUploadSchema.safeParse({ data: PNG.slice(0, -1) }).success).toBe(false);
  });

  it('refuses a picture whose decoded bytes exceed the size limit', () => {
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(PICTURE_MAX_BYTES)]);
    const result = PictureUploadSchema.safeParse({ data: b64(big) });
    expect(result.success).toBe(false);
  });

  it('refuses an empty picture', () => {
    expect(PictureUploadSchema.safeParse({ data: '' }).success).toBe(false);
  });
});

describe('PicturesSchema and the run request', () => {
  it('allows up to five pictures and refuses a sixth', () => {
    const one = { data: PNG };
    expect(PicturesSchema.safeParse([one, one, one, one, one]).success).toBe(true);
    expect(PicturesSchema.safeParse([one, one, one, one, one, one]).success).toBe(false);
  });

  it('is optional on a run request, and a request with pictures keeps the sniffed types', () => {
    const base = { sessionId: 's', projectRoot: '/tmp/p', projectName: 'p', messages: [{ role: 'user', content: 'hi' }] };
    const without = AgentRuntimeRequestSchema.safeParse(base);
    expect(without.success).toBe(true);
    if (without.success) expect(without.data.images).toBeUndefined();
    const withPictures = AgentRuntimeRequestSchema.safeParse({ ...base, images: [{ mediaType: 'image/gif', data: JPEG }] });
    expect(withPictures.success).toBe(true);
    if (withPictures.success) expect(withPictures.data.images).toEqual([{ mediaType: 'image/jpeg', data: JPEG }]);
    expect(AgentRuntimeRequestSchema.safeParse({ ...base, images: [{ data: SVG }] }).success).toBe(false);
  });
});

describe('withoutUserPictures', () => {
  it('leaves a message with no pictures unchanged', () => {
    const message = { role: 'user' as const, content: 'hello' };
    expect(withoutUserPictures(message)).toBe(message);
  });

  it('drops the bytes and says how many pictures were there', () => {
    const dropped = withoutUserPictures({ role: 'user', content: 'see this', images: [{ mediaType: 'image/png', data: PNG }] });
    expect(dropped.images).toBeUndefined();
    expect(dropped.content).toContain('see this');
    expect(dropped.content).toContain(pictureOmittedNote(1));
    expect(JSON.stringify(dropped)).not.toContain(PNG);
  });

  it('uses the plural note for several pictures', () => {
    expect(pictureOmittedNote(2)).toContain('2 pictures from this message were removed');
  });
});
