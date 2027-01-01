/**
 * Measures the movement in a rendered shot, frame by frame, so a frozen ending or a missing camera move shows as zero movement.
 * The stand-in clips are made here with ffmpeg: a still picture (no motion of its own, so all movement is the camera's) and a moving
 * test pattern. Nothing calls a model.
 */
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegPath, run } from '../exec';
import { pieceArgs, type PieceSpec } from '../film';
import { clipCameraOf, clipTailOf, tailWordsOf } from '../clipCamera';

const haveFfmpeg = (() => {
  try {
    return existsSync(ffmpegPath());
  } catch {
    return false;
  }
})();

const exec = promisify(execFile);
const FPS = 24;
const W = 832;
const H = 480;
/** The frames are read at this size in grey, so a pass is quick and small shifts still show. */
const MW = 160;
const MH = 90;

let dir = '';
let still = '';
let moving = '';

/** Makes a stand-in clip: `kind` is the picture, and it lasts `seconds`. */
async function standIn(file: string, source: string, seconds: number): Promise<void> {
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `${source}=size=${W}x${H}:rate=${FPS}`, '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}

/** A still picture as a clip: one picture held for the length, with no change from frame to frame. */
async function frozenClip(file: string, seconds: number): Promise<void> {
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}`, '-frames:v', '1', path.join(dir, 'one.png')]);
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-loop', '1', '-i', path.join(dir, 'one.png'), '-t', String(seconds), '-r', String(FPS), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}

/** The grey frames of a video, as one array of bytes per frame. */
async function framesOf(file: string): Promise<Uint8Array[]> {
  const { stdout } = await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-i', file, '-vf', `scale=${MW}:${MH},format=gray`, '-f', 'rawvideo', '-'], {
    encoding: 'buffer',
    maxBuffer: 512 * 1024 * 1024,
  });
  const buf = stdout as unknown as Buffer;
  const size = MW * MH;
  const out: Uint8Array[] = [];
  for (let i = 0; i + size <= buf.length; i += size) out.push(new Uint8Array(buf.subarray(i, i + size)));
  return out;
}

/** The mean change between each frame and the next. Zero means the picture did not move at all in that step. */
function stepsOf(frames: Uint8Array[]): number[] {
  const steps: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const now = frames[i]!;
    const before = frames[i - 1]!;
    let sum = 0;
    for (let p = 0; p < now.length; p++) sum += Math.abs(now[p]! - before[p]!);
    steps.push(sum / now.length);
  }
  return steps;
}

async function render(spec: PieceSpec): Promise<Uint8Array[]> {
  const out = path.join(dir, `piece-${Math.random().toString(36).slice(2)}.mp4`);
  const result = await run(ffmpegPath(), pieceArgs(spec, out), { nice: false });
  expect(result.code, result.stderr.slice(-400)).toBe(0);
  return framesOf(out);
}

const base: PieceSpec = {
  key: 'k',
  source: { kind: 'clip', file: '', key: 'clip-a', seconds: 2 },
  move: 'hold',
  seconds: 4,
  width: W,
  height: H,
  focus: { x: 0.5, y: 0.5 },
  overlays: [],
  voice: null,
  draft: true,
};

beforeAll(async () => {
  if (!haveFfmpeg) return;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-clipmotion-'));
  still = path.join(dir, 'frozen.mp4');
  moving = path.join(dir, 'moving.mp4');
  await frozenClip(still, 2);
  await standIn(moving, 'testsrc2', 2);
}, 120_000);

afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

// Timing: these renders take a few seconds each on a busy Mac, so the limit is generous. Nothing waits on a fixed pause.
describe.skipIf(!haveFfmpeg)('movement in a rendered shot', () => {
  it('the chosen push in moves a clip that is itself still', async () => {
    const steps = stepsOf(await render({ ...base, source: { ...base.source, file: still, seconds: 4 }, move: 'push_in', seconds: 4 }));
    expect(steps.filter((s) => s > 0.05).length).toBeGreaterThan(steps.length * 0.8);
  }, 120_000);

  it('a clip with Fixed camera, no tail, does not move on its own', async () => {
    const steps = stepsOf(await render({ ...base, source: { ...base.source, file: still, seconds: 4 }, move: 'hold', seconds: 4 }));
    expect(Math.max(...steps)).toBeLessThan(0.01);
  }, 120_000);

  it('a shot longer than its clip does not freeze: the tail pushes in slowly from the last frame', async () => {
    const frames = await framesOf(await (async () => {
      const out = path.join(dir, `tail-${Math.random().toString(36).slice(2)}.mp4`);
      const r = await run(ffmpegPath(), pieceArgs({ ...base, source: { ...base.source, file: still, seconds: 2 }, move: 'hold', seconds: 4 }, out), { nice: false });
      expect(r.code, r.stderr.slice(-400)).toBe(0);
      return out;
    })());
    const steps = stepsOf(frames);
    // The clip covers the first 2 seconds (its frames); the last 2 seconds are the tail. Frames are 24 a second.
    const tail = steps.slice(Math.round(2 * FPS) + 2, steps.length - 2);
    expect(tail.length).toBeGreaterThan(20);
    expect(tail.filter((s) => s > 0.05).length).toBeGreaterThan(tail.length * 0.8);
  }, 120_000);

  it('the clip keeps its own motion, and the chosen move still runs over the whole shot', async () => {
    const steps = stepsOf(await render({ ...base, source: { ...base.source, file: moving, seconds: 2 }, move: 'push_in', seconds: 4 }));
    const tail = steps.slice(Math.round(2 * FPS) + 2, steps.length - 2);
    expect(tail.filter((s) => s > 0.05).length).toBeGreaterThan(tail.length * 0.8);
  }, 120_000);
});

describe('which camera a clip shot is given', () => {
  it('a chosen move runs over the whole shot, and Fixed camera pushes in only over the tail', () => {
    expect(clipCameraOf('push_in', 2, 4, 1)).toEqual({ move: 'push_in', progress: 0.25 });
    expect(clipCameraOf('hold', 2, 4, 1)).toEqual({ move: 'push_in', progress: 0 });
    expect(clipCameraOf('hold', 2, 4, 3)).toEqual({ move: 'push_in', progress: 0.5 });
    expect(clipCameraOf('pan_left', 4, 4, 2)).toEqual({ move: 'pan_left', progress: 0.5 });
  });

  it('tells the person which way a shorter clip is filled', () => {
    expect(tailWordsOf('hold', 4.9, 8)).toBe('The clip is 4.9 s. The last 3.1 s of this shot slowly push in on its last frame.');
    expect(tailWordsOf('pan_left', 4.9, 8)).toBe('The clip is 4.9 s. After it ends, the picture stands still while the camera moves.');
    expect(tailWordsOf('hold', 8, 8)).toBeNull();
  });

  it('a tail shorter than a twentieth of a second is no tail', () => {
    expect(clipTailOf(4.96, 5)).toBe(0);
    expect(clipTailOf(4.9, 8)).toBeCloseTo(3.1, 3);
  });
});

describe('a clip whose words already hold a move', () => {
  it('gets the chosen move once: a steady clip from now on, and an older clip keeps its own move only in its words', async () => {
    const { pictureOf } = await import('../film');
    const take = (camera?: 'steady') => ({ id: 't', kind: 'clip' as const, asset: 'a1', mime: 'video/mp4', width: 832, height: 480, seconds: 2, by: 'x', prompt: '', costCents: 0, at: 0, ...(camera ? { camera } : {}) });
    const shot = (t: ReturnType<typeof take>) => ({ id: 's', clip: 't', still: null, takes: [t] }) as never;
    const file = () => '/f.mp4';
    expect(pictureOf(shot(take('steady')), file)).toMatchObject({ kind: 'clip', steady: true });
    expect(pictureOf(shot(take()), file)).toMatchObject({ kind: 'clip', steady: false });
  });
});
