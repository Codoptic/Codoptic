import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ffmpegPath } from '../exec';
import { posterFile, startPicture } from '../poster';
import type { Take } from '../types';
import { project, shot } from './fixtures';

const haveFfmpeg = (() => {
  try {
    return existsSync(ffmpegPath());
  } catch {
    return false;
  }
})();

const run = promisify(execFile);
const clipTake: Take = { id: 'c1', kind: 'clip', asset: 'e'.repeat(64), mime: 'video/mp4', width: 320, height: 240, seconds: 4, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
const stillTake: Take = { id: 't1', kind: 'still', asset: 'f'.repeat(64), mime: 'image/png', width: 320, height: 240, by: 'upload', prompt: 'x', costCents: 0, at: 1 };

describe('start picture', () => {
  it('is the first still when nothing is chosen, as it has always been', () => {
    const p = project({ shots: [shot('s1'), shot('s2', { takes: [stillTake], still: 't1' })] });
    expect(startPicture(p)).toMatchObject({ shot: { id: 's2' }, at: 0 });
  });

  it('is the frame chosen, at the chosen time of a clip', () => {
    const p = project({ shots: [shot('s1', { takes: [stillTake], still: 't1' }), shot('s3', { seconds: 4, takes: [clipTake], clip: 'c1' })], poster: { shot: 's3', at: 2 } });
    expect(startPicture(p)).toMatchObject({ shot: { id: 's3' }, at: 2, take: { id: 'c1' } });
  });

  it('falls back to the first still when the chosen shot has no picture', () => {
    const p = project({ shots: [shot('s1', { takes: [stillTake], still: 't1' }), shot('s2')], poster: { shot: 's2', at: 0 } });
    expect(startPicture(p)).toMatchObject({ shot: { id: 's1' } });
  });
});

describe.skipIf(!haveFfmpeg)('a frame of a clip', () => {
  it('is made once, is cached, and a trimmed start counts from the clip itself', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'poster-'));
    try {
      const clip = path.join(dir, 'clip.mp4');
      await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
      const assets = new Map([[clipTake.asset, clip]]);
      const work = path.join(dir, 'work');
      const at2 = await posterFile(project({ shots: [shot('s3', { seconds: 4, takes: [clipTake], clip: 'c1' })], poster: { shot: 's3', at: 2 } }), (id) => assets.get(id) ?? null, work);
      const again = await posterFile(project({ shots: [shot('s3', { seconds: 4, takes: [clipTake], clip: 'c1' })], poster: { shot: 's3', at: 2 } }), (id) => assets.get(id) ?? null, work);
      expect(at2).toBe(again);
      const at0 = await posterFile(project({ shots: [shot('s3', { seconds: 4, takes: [clipTake], clip: 'c1' })], poster: { shot: 's3', at: 0 } }), (id) => assets.get(id) ?? null, work);
      expect(at0).not.toBe(at2);
      // A shot trimmed to start at 1 s, with its frame at 1 s: the same frame as the clip's own 2 s.
      const trimmed = await posterFile(project({ shots: [shot('s3', { seconds: 2, takes: [{ ...clipTake, trimFrom: 1 }], clip: 'c1' })], poster: { shot: 's3', at: 1 } }), (id) => assets.get(id) ?? null, path.join(dir, 'work2'));
      expect((await fs.readFile(trimmed!)).equals(await fs.readFile(at2!))).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
