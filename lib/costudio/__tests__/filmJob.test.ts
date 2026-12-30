import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProgress, runFfmpegJob } from '../film';

describe('parseProgress', () => {
  it('reads the time reached from ffmpeg progress lines, in seconds', () => {
    expect(parseProgress('out_time_us=12500000')).toBe(12.5);
    expect(parseProgress('progress=continue')).toBeNull();
    expect(parseProgress('out_time_us=N/A')).toBeNull();
  });
});

describe('runFfmpegJob', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'costudio-job-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('removes its partial file and reports the failure when ffmpeg cannot read its input', async () => {
    const out = path.join(dir, 'film.mp4');
    await expect(runFfmpegJob(['-hide_banner', '-y', '-i', path.join(dir, 'missing.mp4'), out], out, { totalSeconds: 1 })).rejects.toThrow(/could not make the film/);
    expect(existsSync(path.join(dir, 'film.part.mp4'))).toBe(false);
    expect(existsSync(out)).toBe(false);
  });

  it('stops at once when the signal is already aborted, and leaves nothing behind', async () => {
    const out = path.join(dir, 'stopped.mp4');
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      runFfmpegJob(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=5', '-t', '5', out], out, { totalSeconds: 5, signal: ctl.signal }),
    ).rejects.toThrow();
    expect(existsSync(out)).toBe(false);
    expect(existsSync(path.join(dir, 'stopped.part.mp4'))).toBe(false);
  });
});
