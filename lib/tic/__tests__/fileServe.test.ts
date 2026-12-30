import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveTicFile } from '../fileServe';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let folder: string;
let outside: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-serve-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-serve-out-'));
  await mkdir(path.join(folder, 'images'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('serving a Tic file', () => {
  it('serves a picture inline, with no script-capable type and nosniff', async () => {
    await writeFile(path.join(folder, 'images', 'fox.png'), PNG);
    const res = await serveTicFile(folder, 'images/fox.png');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-disposition']).toMatch(/^inline/);
  });

  it('never serves an SVG or HTML file as a page: it is an attachment with a neutral type', async () => {
    await writeFile(path.join(folder, 'images', 'evil.svg'), '<svg onload="alert(1)"></svg>');
    await writeFile(path.join(folder, 'images', 'page.html'), '<script>alert(1)</script>');
    for (const name of ['images/evil.svg', 'images/page.html']) {
      const res = await serveTicFile(folder, name);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['content-disposition']).toMatch(/^attachment/);
    }
  });

  it('refuses a path that leaves the folder, an absolute path and a link out', async () => {
    await writeFile(path.join(outside, 'secret.png'), PNG);
    await symlink(path.join(outside, 'secret.png'), path.join(folder, 'images', 'link.png'));
    expect((await serveTicFile(folder, '../secret.png')).status).toBe(404);
    expect((await serveTicFile(folder, path.join(outside, 'secret.png'))).status).toBe(404);
    expect((await serveTicFile(folder, 'images/link.png')).status).toBe(404);
  });

  it('answers 404 for a missing file and for a folder', async () => {
    expect((await serveTicFile(folder, 'images/none.png')).status).toBe(404);
    expect((await serveTicFile(folder, 'images')).status).toBe(404);
  });
});
