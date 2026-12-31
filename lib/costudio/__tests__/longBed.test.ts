// @vitest-environment node
/**
 * A film longer than the stored bed's cap keeps its music to the end. Measured with the project's own ffmpeg on the bed file that
 * a render gets: its length, and whether its last ten seconds are silent.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bedFileFor, MAX_STORED_SECONDS } from '../bed';
import { ffmpegPath, ffprobePath } from '../exec';

/** The film maker's own program: without it there is nothing to measure. */
const haveFfmpeg = (() => {
  try {
    return Boolean(ffmpegPath());
  } catch {
    return false;
  }
})();

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'long-bed-'));
});
afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

const seconds = (file: string): number =>
  Number(execFileSync(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

/** The mean volume in dB of the last ten seconds; -Infinity-ish values mean silence. */
function tailMeanDb(file: string, total: number): number {
  const run = spawnSync(ffmpegPath(), ['-hide_banner', '-ss', String(total - 10), '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const match = /mean_volume: (-?[\d.]+) dB/.exec(run.stderr);
  return match ? Number(match[1]) : -Infinity;
}

describe.skipIf(!haveFfmpeg)('the music of a film longer than the stored bed', () => {
  it('is still playing in the last ten seconds of a 300-second film', async () => {
    const total = 300;
    expect(total).toBeGreaterThan(MAX_STORED_SECONDS);
    const project = {
      music: { asset: null, level: 0.5, title: 'Warm bed', made: { mood: 'warm' as const, seed: 7, seconds: MAX_STORED_SECONDS } },
      shots: [] as { seconds: number }[],
    };
    const file = await bedFileFor(project as never, total, { workDir: path.join(dir, 'work'), assetPath: () => null });
    expect(file).not.toBeNull();
    expect(seconds(file!)).toBeGreaterThanOrEqual(total - 0.5);
    expect(tailMeanDb(file!, total)).toBeGreaterThan(-60);
  }, 120_000);
});
