/** Films of one to five seconds, silent and spoken, must export: a short silent film once failed to encode. Off unless COSTUDIO_MEASURE=1. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../exec';
import { renderFilm } from '../film';
import { project, shot } from './fixtures';
import type { Take } from '../types';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';
const made: string[] = [];
afterAll(async () => {
  for (const d of made) await fs.rm(d, { recursive: true, force: true });
});

describe.skipIf(!ENABLED)('short films export', () => {
  for (const seconds of [1, 2, 2.9, 3, 5]) {
    for (const spoken of [false, true]) {
      it(`a ${seconds} s film, ${spoken ? 'spoken' : 'silent'}, exports at its length`, async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v9-short-'));
        made.push(dir);
        const png = path.join(dir, 'p.png');
        await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x336699:s=640x360', '-frames:v', '1', png]);
        const take: Take = { id: 't', kind: 'still', asset: 'a'.repeat(64), mime: 'image/png', width: 640, height: 360, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
        const p = project({
          voice: { on: spoken, engine: 'mac', name: 'Samantha', rate: 150 },
          shots: [shot('s1', { seconds, line: spoken ? 'Hi.' : '', takes: [take], still: 't' })],
        });
        const r = await renderFilm({ project: p, format: '16:9', draft: true, assetPath: (id) => (id === take.asset ? png : null), workDir: dir }, { normalise: true });
        const { stdout } = await run(ffmpegPath().replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', r.file]);
        expect(Math.abs(Number(stdout) - r.plan.total)).toBeLessThan(0.15);
      }, 120_000);
    }
  }
});
