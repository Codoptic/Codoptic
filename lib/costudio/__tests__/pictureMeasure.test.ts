/**
 * Proves the PICTURE of an exported film, not only its sound. A clip changes colour every second (red, green, blue, yellow,
 * white, grey), so each frame says which part of the clip the film showed. Each check reads frames from the real export with the
 * project's ffmpeg. Off unless COSTUDIO_MEASURE=1, because it renders films.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../exec';
import { apply } from '../ops';
import { renderFilm } from '../film';
import { place, type Spoken } from '../timeline';
import type { Op, Project, Take } from '../types';
import { project, shot } from './fixtures';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';
const HASH_CLIP = 'c'.repeat(64);
const HASH_STILL = 's'.repeat(64);
/** The colour of each second of the clip, and its name. */
const SCHEDULE: [number, number, number][] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [255, 255, 255],
  [128, 128, 128],
];
const NAMES = ['red', 'green', 'blue', 'yellow', 'white', 'grey'];

const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await fs.rm(dir, { recursive: true, force: true });
});

/** One pixel (the average of a frame at a time) as RGB, and the nearest colour name. */
async function colourAt(file: string, seconds: number): Promise<string> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', seconds.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer', maxBuffer: 1 << 20 });
  const [R, G, B] = [r.stdout[0]!, r.stdout[1]!, r.stdout[2]!];
  let best = 0;
  let bestD = Infinity;
  SCHEDULE.forEach((c, i) => {
    const d = (c[0] - R) ** 2 + (c[1] - G) ** 2 + (c[2] - B) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return NAMES[best]!;
}

/** The colour the clip shows at a time, from its schedule. */
const expected = (clipSeconds: number) => NAMES[Math.min(5, Math.floor(clipSeconds))]!;

/** A frame as grey pixels, for comparing two films frame by frame. */
async function greyFrame(file: string, seconds: number): Promise<Buffer> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', seconds.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=160:90,format=gray', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 1 << 22 });
  return r.stdout;
}

function meanDifference(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / Math.max(1, Math.min(a.length, b.length));
}

async function fixtures(): Promise<{ dir: string; assets: Map<string, string>; clipTake: Take; stillTake: Take }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v9-picture-'));
  made.push(dir);
  const clip = path.join(dir, 'colours.mp4');
  const inputs = SCHEDULE.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=0x${c.map((v) => v.toString(16).padStart(2, '0')).join('')}:s=320x240:r=30:d=1`]);
  const concat = `${SCHEDULE.map((_, i) => `[${i}:v]`).join('')}concat=n=6:v=1:a=0[v]`;
  await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', concat, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
  const still = path.join(dir, 'detail.png');
  // A picture with fine detail, so a camera move shows in the frames.
  await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360', '-frames:v', '1', still]);
  const assets = new Map([
    [HASH_CLIP, clip],
    [HASH_STILL, still],
  ]);
  const clipTake: Take = { id: 'k', kind: 'clip', asset: HASH_CLIP, mime: 'video/mp4', width: 320, height: 240, seconds: 6, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
  const stillTake: Take = { id: 't', kind: 'still', asset: HASH_STILL, mime: 'image/png', width: 640, height: 360, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
  return { dir, assets, clipTake, stillTake };
}

function edit(p: Project, list: Op[], spoken: Spoken = {}): Project {
  const r = apply(p, list, { spoken, newId: idMaker() });
  if (!r.ok) throw new Error(r.error);
  return r.project;
}

/** Ids that are the same every time a test runs, so each film is the same film. */
let ids = 0;
function idMaker(): () => string {
  return () => `p${++ids}`;
}

/** For each shot of a film: check the picture at the first and last frame of the shot, against the clip's colour at that time. */
async function checkPieces(file: string, p: Project, placed: { shot: string; start: number; seconds: number }[]): Promise<{ shot: string; first: string; want1: string; last: string; wantLast: string }[]> {
  const out: { shot: string; first: string; want1: string; last: string; wantLast: string }[] = [];
  for (const piece of placed) {
    const s = p.shots.find((x) => x.id === piece.shot)!;
    const take = s.takes.find((t) => t.id === s.clip)!;
    const from = take.trimFrom ?? 0;
    const first = await colourAt(file, piece.start + 0.05);
    const last = await colourAt(file, piece.start + piece.seconds - 0.05);
    out.push({ shot: piece.shot, first, want1: expected(from + 0.05), last, wantLast: expected(from + piece.seconds - 0.05) });
  }
  return out;
}

describe.skipIf(!ENABLED)('the picture of an exported film', () => {
  it('a trim starts on the trimmed frame, not the clip start: 3 to 5 s shows yellow first', async () => {
    const f = await fixtures();
    const base = project({ shots: [shot('s1', { seconds: 2, takes: [f.clipTake], clip: 'k' })] });
    const p = edit(base, [{ op: 'trim_shot', id: 's1', from: 3, to: 5 }]);
    const r = await renderFilm({ project: p, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    const checks = await checkPieces(r.file, p, r.plan.placed);
    expect(checks).toEqual([{ shot: 's1', first: 'yellow', want1: 'yellow', last: 'white', wantLast: 'white' }]);
  }, 240_000);

  it('a split at 3 s plays red, green, blue, then yellow, white, grey: the second half starts at 3 s of the clip, not at red', async () => {
    const f = await fixtures();
    const base = project({ shots: [shot('s1', { seconds: 6, takes: [f.clipTake], clip: 'k' })] });
    const p = edit(base, [{ op: 'split_shot', id: 's1', at: 3 }]);
    const r = await renderFilm({ project: p, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    const checks = await checkPieces(r.file, p, r.plan.placed);
    expect(checks.map((c) => [c.first, c.last, c.first === c.want1, c.last === c.wantLast])).toEqual([
      ['red', 'blue', true, true],
      ['yellow', 'grey', true, true],
    ]);
  }, 240_000);

  it('a split of a split half, and a trim of a split half, start and end on the right frame', async () => {
    const f = await fixtures();
    const base = project({ shots: [shot('s1', { seconds: 6, takes: [f.clipTake], clip: 'k' })] });
    // Split at 3, then the second half (yellow to grey) at its 1.5 s: white to grey, then trim the first of those halves to 3.5 to 4.5 s.
    let p = edit(base, [{ op: 'split_shot', id: 's1', at: 3 }]);
    p = edit(p, [{ op: 'split_shot', id: p.shots[1]!.id, at: 1.5 }]);
    const r = await renderFilm({ project: p, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    const checks = await checkPieces(r.file, p, r.plan.placed);
    expect(checks.map((c) => [c.first, c.last])).toEqual([
      ['red', 'blue'],
      ['yellow', 'white'],
      ['white', 'grey'],
    ]);
    // The trim: the first half of the last piece moves its in-point to 4.5 s of the clip and keeps 1 s.
    const last = p.shots[2]!;
    p = edit(p, [{ op: 'trim_shot', id: last.id, from: 4.5, to: 5.5 }]);
    const r2 = await renderFilm({ project: p, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    const c2 = await checkPieces(r2.file, p, r2.plan.placed);
    expect(c2[2]).toMatchObject({ first: 'white', want1: 'white', last: 'grey', wantLast: 'grey' });
  }, 360_000);

  it('a push-in that a split cuts keeps moving across the cut: the frames either side match the unsplit film', async () => {
    const f = await fixtures();
    const base = project({ shots: [shot('s1', { seconds: 6, move: 'push_in', takes: [f.stillTake], still: 't' })] });
    const whole = await renderFilm({ project: base, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    // Both films have the same name in the same folder: the first is copied aside before the second is made.
    const wholeCopy = path.join(f.dir, 'whole.mp4');
    await fs.copyFile(whole.file, wholeCopy);
    const split = edit(base, [{ op: 'split_shot', id: 's1', at: 3 }]);
    const cut = await renderFilm({ project: split, format: '16:9', draft: true, assetPath: (id) => f.assets.get(id) ?? null, workDir: f.dir }, { normalise: false });
    // Just before and just after the cut, and near the end: the split film shows the same frame as the unsplit one.
    const diffs = [];
    for (const t of [2.8, 3.0, 3.2, 5.6]) {
      diffs.push(meanDifference(await greyFrame(wholeCopy, t), await greyFrame(cut.file, t)));
    }
    expect(Math.max(...diffs)).toBeLessThan(3);
  }, 360_000);
});
