import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GALLERY, galleryProblems, startExample } from '../agents/gallery';
import { listTics } from '../store';

let folder = '';
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'gallery-'));
  process.env.CODOPTIC_STATE_DIR = folder;
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('the example gallery', () => {
  it('has six examples, each with a title and one line on its card', () => {
    expect(GALLERY).toHaveLength(6);
    for (const entry of GALLERY) expect(entry.title && entry.blurb).toBeTruthy();
  });

  it('every example saves as a valid agent that sends nothing and names nobody', () => {
    for (const entry of GALLERY) expect({ id: entry.id, problems: galleryProblems(entry) }).toEqual({ id: entry.id, problems: [] });
  });

  it('starting one makes a paused Tic and turns nothing on', async () => {
    const started = await startExample('weekly-report');
    expect(started).toEqual({ ok: true, name: 'Weekly report' });
    const tic = (await listTics()).find((item) => item.name === 'Weekly report');
    expect(tic?.agent).toMatchObject({ starts: ['weekly fri 16:00'], sendsTo: [] });
    const again = await startExample('weekly-report');
    expect(again).toEqual({ ok: true, name: 'Weekly report 2' });
  });

  it('refuses a name that is not in the gallery', async () => {
    await expect(startExample('made-up-one')).resolves.toMatchObject({ ok: false });
  });
});
