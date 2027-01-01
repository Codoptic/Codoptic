/**
 * The start list with thirty films (COSTUDIO_MEASURE=1; needs ffmpeg). Ten of the films are clips without a start picture in the
 * list's folders. Measured: the time of the first list, the time of ten start pictures made one after another, and the time until
 * every film shows its picture. Results go to COSTUDIO_MEASURE_OUT as JSON when set. Measurement only: no change depends on it.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../exec';
import { posterFile } from '../poster';
import { project, shot } from './fixtures';
import type { Project, Take } from '../types';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';
const dir = path.join(os.tmpdir(), `v9-list-${process.pid}`);
const previousState = process.env.CODOPTIC_STATE_DIR;

function clipTake(asset: string): Take {
  return { id: 'c1', kind: 'clip', asset, mime: 'video/mp4', width: 1920, height: 1080, seconds: 3, trimFrom: 0, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
}
function stillTake(asset: string): Take {
  return { id: 't1', kind: 'still', asset, mime: 'image/png', width: 1920, height: 1080, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
}

describe.skipIf(!ENABLED)('the start list with thirty films', () => {
  beforeAll(async () => {
    await fs.mkdir(dir, { recursive: true });
    process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  });
  afterAll(async () => {
    if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = previousState;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lists thirty films without waiting for the ten start pictures, and the pictures exist afterwards', async () => {
    const store = await import('../store');
    const { costudioRoot, readAsset, readProject, storeAsset, listProjects } = store;
    // A clip and a still, as real files, so the list has something to read.
    const clipFile = path.join(dir, 'clip.mp4');
    await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clipFile]);
    const clipBytes = new Uint8Array(await fs.readFile(clipFile));
    const still = path.join(dir, 'still.png');
    await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=0x336699:s=1280x720', '-frames:v', '1', still]);
    const stillBytes = new Uint8Array(await fs.readFile(still));
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const id = (i + 1).toString(16).padStart(16, '0');
      ids.push(id);
      const base = project({ id, title: `Film ${i + 1}`, shots: [] });
      const film: Project = { ...base, shots: [] };
      await fs.mkdir(path.join(costudioRoot(), 'projects', id), { recursive: true });
      await fs.writeFile(path.join(costudioRoot(), 'projects', id, 'project.json'), JSON.stringify(film));
      const clip = await storeAsset(id, 'clip', clipBytes);
      const picture = await storeAsset(id, 'picture', stillBytes);
      if (!clip.ok || !picture.ok) throw new Error('asset');
      const withShots: Project = i < 10
        ? { ...film, shots: [shot('s1', { takes: [clipTake(clip.hash)], clip: 'c1' })], poster: { shot: 's1', at: 1 } }
        : { ...film, shots: [shot('s1', { takes: [stillTake(picture.hash)], still: 't1' })] };
      await fs.writeFile(path.join(costudioRoot(), 'projects', id, 'project.json'), JSON.stringify(withShots));
    }
    expect((await readProject(ids[0]!))?.shots.length).toBe(1);

    // What the list used to wait for: the ten pictures made one after another, in folders of their own (not the list's).
    const tenStart = performance.now();
    const sourcesFound: boolean[] = [];
    const madeFiles: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < 10; i++) {
      const p = (await readProject(ids[i]!))!;
      const source = await readAsset(p.id, p.shots[0]!.takes[0]!.asset);
      sourcesFound.push(!!source);
      const made = await posterFile(p, () => source?.path ?? null, path.join(dir, `sequential-${i}`), { make: true }).catch((e: Error) => `error: ${e.message}`);
      if (typeof made === 'string' && !made.startsWith('error:')) madeFiles.push(made);
      else errors.push(String(made));
    }
    const tenMs = performance.now() - tenStart;

    // The first list: the ten clip films have no start picture in the list's folders yet.
    const t0 = performance.now();
    const first = await listProjects();
    const firstMs = performance.now() - t0;
    expect(first.length).toBe(30);
    const withPosterFirst = first.slice(0, 30).filter((s) => s.poster).length;

    // The background pictures: wait until the list shows them all (or a long time has passed).
    let second = await listProjects();
    for (let k = 0; k < 120 && second.filter((s) => s.poster).length < 30; k++) {
      await new Promise((r) => setTimeout(r, 250));
      second = await listProjects();
    }
    const t2 = performance.now();
    const third = await listProjects();
    const settledMs = performance.now() - t2;
    const result = {
      films: 30,
      clipFilmsWithoutPictureAtFirstList: 10,
      firstListMs: Math.round(firstMs),
      firstListPosters: withPosterFirst,
      tenPicturesSequentialMs: Math.round(tenMs),
      postersShownAfter: third.filter((s) => s.poster).length,
      sourcesFound: sourcesFound.filter(Boolean).length,
      madeFiles: madeFiles.length,
      errors: errors.length,
      listOnceSettledMs: Math.round(settledMs),
    };
    if (process.env.COSTUDIO_MEASURE_OUT) {
      await fs.mkdir(process.env.COSTUDIO_MEASURE_OUT, { recursive: true });
      await fs.writeFile(path.join(process.env.COSTUDIO_MEASURE_OUT, 'start-list.json'), JSON.stringify(result, null, 2));
    }
    expect(sourcesFound.every(Boolean)).toBe(true);
    expect(result.postersShownAfter).toBe(30);
    expect(result.sourcesFound).toBe(10);
    expect(result.firstListMs).toBeLessThan(1000);
  }, 600_000);
});
