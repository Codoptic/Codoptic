import { describe, expect, it } from 'vitest';
import { GET } from '../route';

const call = (face: string) => GET(new Request('http://codoptic-tests.invalid/'), { params: Promise.resolve({ face }) });

describe('GET /api/codesign/fonts/[face]', () => {
  it('sends a listed bundled face as a WOFF2 file that nothing can run', async () => {
    const res = await call('bundled-inter-400-normal-latin');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('font/woff2');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(new Uint8Array(await res.arrayBuffer()).subarray(0, 4)).toEqual(new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
  });

  it('refuses a name that is not a listed face, so a path is never read', async () => {
    expect((await call('../../package')).status).toBe(404);
    expect((await call('bundled-inter-999-normal-latin')).status).toBe(404);
  });
});
