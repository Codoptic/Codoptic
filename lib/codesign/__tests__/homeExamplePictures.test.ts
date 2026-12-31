import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { examplePicture, examplesCacheDir, setBrowserOpenerForTests } from '../homeExamplePictures';

const stateRoot = mkdtempSync(path.join(os.tmpdir(), 'codoptic-examples-'));
const fakeBrowser = {} as Browser;

beforeAll(() => {
  process.env.CODOPTIC_STATE_DIR = stateRoot;
  setBrowserOpenerForTests(async () => fakeBrowser);
});
afterAll(() => {
  setBrowserOpenerForTests(null);
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(stateRoot, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the home page example pictures', () => {
  it('is none for a kind with no example', async () => {
    expect(await examplePicture('nope', async () => Buffer.from('x'))).toBeNull();
  });

  it('draws one picture once for every request that asks for it while it is being drawn', async () => {
    let calls = 0;
    const draw = async () => {
      calls += 1;
      await sleep(30);
      return Buffer.from('png-slide');
    };
    const [a, b] = await Promise.all([examplePicture('slide', draw), examplePicture('slide', draw)]);
    expect(calls).toBe(1);
    expect(a?.toString()).toBe('png-slide');
    expect(b?.toString()).toBe('png-slide');
  });

  it('draws the pictures one after another, never two at once', async () => {
    let running = 0;
    let most = 0;
    const draw = async () => {
      running += 1;
      most = Math.max(most, running);
      await sleep(15);
      running -= 1;
      return Buffer.from('p');
    };
    await Promise.all(['app', 'document', 'web', 'poster'].map((kind) => examplePicture(kind, draw)));
    expect(most).toBe(1);
  });

  it('keeps each picture on disk, so a later request is served without drawing it again', async () => {
    let calls = 0;
    const draw = async () => {
      calls += 1;
      return Buffer.from('kept');
    };
    await examplePicture('social', draw);
    const again = await examplePicture('social', draw);
    expect(calls).toBe(1);
    expect(again?.toString()).toBe('kept');
    const files = await fs.readdir(examplesCacheDir());
    expect(files.some((f) => f.startsWith('social-') && f.endsWith('.png'))).toBe(true);
  });

  it('tries again after a picture fails to draw', async () => {
    // Nothing is kept for this kind yet, so the draw really runs.
    rmSync(examplesCacheDir(), { recursive: true, force: true });
    await expect(examplePicture('web', async () => { throw new Error('no browser'); })).rejects.toThrow('no browser');
    const png = await examplePicture('web', async () => Buffer.from('second'));
    expect(png?.toString()).toBe('second');
  });
});
