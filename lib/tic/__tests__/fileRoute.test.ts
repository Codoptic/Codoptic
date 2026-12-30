/** The Tic file route, called as a request: awkward names must not break the header, and nothing outside the folder is served. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/tic/files/route';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-route-'));
  process.env.CODOPTIC_TIC_FILES = folder;
});
afterEach(async () => {
  delete process.env.CODOPTIC_TIC_FILES;
  await rm(folder, { recursive: true, force: true });
});

const get = (rel: string) => GET(new Request(`http://localhost/api/tic/files?path=${encodeURIComponent(rel)}`));

describe('the Tic file route', () => {
  it.each([
    ['計画.docx'],
    ['report 🚀.pdf'],
    ['say "hi".txt'],
    ['line\nbreak.txt'],
  ])('serves %s with an ASCII fallback and an RFC 6266 UTF-8 name', async (name) => {
    await writeFile(path.join(folder, name), 'hello');
    const res = await get(name);
    expect(res.status).toBe(200);
    const disposition = res.headers.get('content-disposition') ?? '';
    // Every character must fit in a header: ASCII only, no line break.
    expect(/^[\x20-\x7e]*$/.test(disposition)).toBe(true);
    expect(disposition).toMatch(/^attachment; filename="[^"\r\n]*"; filename\*=UTF-8''/);
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`);
  });

  it('refuses a path that leaves the folder', async () => {
    const res = await get('../etc.txt');
    expect(res.status).toBe(404);
  });

  it('answers a check without sending the bytes, so a card can say the file is gone', async () => {
    await writeFile(path.join(folder, 'there.pdf'), 'x');
    const here = await GET(new Request('http://localhost/api/tic/files?path=there.pdf&check=1'));
    expect(here.status).toBe(200);
    expect(await here.text()).toBe('');
    const gone = await GET(new Request('http://localhost/api/tic/files?path=gone.pdf&check=1'));
    expect(gone.status).toBe(404);
  });

  it('is also reached from the phone route, which the gateway lets through', async () => {
    await writeFile(path.join(folder, 'there.pdf'), 'x');
    const { GET: phoneGet } = await import('@/app/api/phone/tic/files/route');
    const res = await phoneGet(new Request('http://localhost/api/phone/tic/files?path=there.pdf'));
    expect(res.status).toBe(200);
  });
});
