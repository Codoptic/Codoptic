import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkTicFile, LIMITS_MB, tooBigWords } from '../files';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let folder: string;
let outside: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-files-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-outside-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('files Tic may send', () => {
  it('accepts a picture inside Tic\'s own folder and reads its type from the bytes', async () => {
    await mkdir(path.join(folder, 'images'));
    await writeFile(path.join(folder, 'images', 'fox.bin'), PNG);
    const checked = await checkTicFile({ path: path.join(folder, 'images', 'fox.bin'), mime: 'image/png', name: 'fox.png' }, folder);
    expect(checked).toMatchObject({ ok: true, size: PNG.length });
    if (checked.ok) expect(checked.mime).toBe('image/png');
  });

  it('refuses a file outside the folder, even through a link inside it', async () => {
    await writeFile(path.join(outside, 'secret.png'), PNG);
    await symlink(path.join(outside, 'secret.png'), path.join(folder, 'link.png'));
    const direct = await checkTicFile({ path: path.join(outside, 'secret.png'), mime: 'image/png', name: 's.png' }, folder);
    const viaLink = await checkTicFile({ path: path.join(folder, 'link.png'), mime: 'image/png', name: 'l.png' }, folder);
    expect(direct).toMatchObject({ ok: false });
    expect(viaLink).toMatchObject({ ok: false });
  });

  it('refuses a missing file and a folder', async () => {
    await mkdir(path.join(folder, 'sub'));
    expect(await checkTicFile({ path: path.join(folder, 'nope.png'), mime: 'image/png', name: 'n.png' }, folder)).toMatchObject({ ok: false });
    expect(await checkTicFile({ path: path.join(folder, 'sub'), mime: 'image/png', name: 'sub' }, folder)).toMatchObject({ ok: false });
  });

  it('says in words when a file is too large for a channel, and where it is kept', () => {
    const words = tooBigWords({ path: path.join(folder, 'images', 'big.png'), mime: 'image/png', name: 'big.png' }, 'telegram', 12 * 1024 * 1024, folder);
    expect(words).toContain('12.0 MB');
    expect(words).toContain(`Telegram`);
    expect(words).toContain(`${LIMITS_MB.telegram.photo} MB`);
    expect(words).toContain(path.join('images', 'big.png'));
  });
});
