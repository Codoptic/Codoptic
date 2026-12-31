import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    // A stand-in ffmpeg, first on PATH: it writes the partial file it is given, then fails as ffmpeg does on an unreadable input.
    // Real ffmpeg is not needed, so this checks the same thing on any computer.
    const bin = path.join(dir, 'bin');
    await mkdir(bin);
    const fake = path.join(bin, 'ffmpeg');
    await writeFile(fake, '#!/bin/sh\nfor last; do :; done\n: > "$last"\necho "Invalid data found when processing input" >&2\nexit 1\n');
    await chmod(fake, 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${before ?? ''}`;
    const out = path.join(dir, 'film.mp4');
    try {
      await expect(runFfmpegJob(['-hide_banner', '-y', '-i', path.join(dir, 'missing.mp4'), out], out, { totalSeconds: 1 })).rejects.toThrow(/could not make the film/);
    } finally {
      if (before === undefined) delete process.env.PATH;
      else process.env.PATH = before;
    }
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
