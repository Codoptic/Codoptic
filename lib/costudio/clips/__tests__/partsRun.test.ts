// @vitest-environment node
/**
 * A shot in parts, end to end on the real film store: each part starts from the last good frame of the one before, a Stop keeps the
 * finished parts and the next Make carries on, a failed later part keeps the finished ones and says so, and the joined clip has no
 * repeated frame at a seam. The clip program is a stand-in: ffmpeg draws each part from its picture, as the program does.
 */
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../../exec';
import { changeProject, createProject, readAsset, readProject, storeAsset } from '../../store';
import type { Project } from '../../types';
import { makeClip, type ClipEnv, type ClipProgram } from '../job';
import type { StoredJob } from '../../jobs';
import { framesForParts, planParts } from '../parts';

const haveFfmpeg = (() => {
  try {
    return existsSync(ffmpegPath());
  } catch {
    return false;
  }
})();

const exec = promisify(execFile);
const W = 160;
const H = 90;
const DROP = 4;
let root = '';
let seq = 0;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-parts-tests-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  process.env.CODOPTIC_STATE_DIR = await fs.mkdtemp(path.join(root, 'case-'));
});

/** A stand-in clip from its picture: the first DROP frames are the picture itself, then it moves a little each frame. */
async function standIn(picture: string, out: string, frames: number): Promise<void> {
  const zoom = "z='1+0.01*(on-3)*gte(on\\,4)':d=1:s=" + W + 'x' + H + ':fps=24';
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-loop', '1', '-i', picture, '-vf', `scale=${W}:${H},zoompan=${zoom},trim=start_frame=${DROP},setpts=PTS-STARTPTS`, '-frames:v', String(frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
}

interface Call { picture: string; out: string; frames: number }
/** A program that records each part it is asked for. `failAt` makes that call fail; `holdAt` makes it run until it is stopped. */
function stubProgram(calls: Call[], opts: { failAt?: number; holdAt?: number } = {}): ClipProgram {
  return {
    modelDir: '/m',
    tokenizerDir: '/t',
    python: 'py',
    script: 's',
    spawn: (_command, args, onLine) => {
      const arg = (name: string) => args[args.indexOf(name) + 1]!;
      const idx = calls.length;
      const call = { picture: arg('--picture'), out: arg('--out'), frames: Number(arg('--frames')) };
      calls.push(call);
      let finish!: (end: { code: number | null; couldNotStart: boolean }) => void;
      const exited = new Promise<{ code: number | null; couldNotStart: boolean }>((resolve) => (finish = resolve));
      void (async () => {
        if (idx === opts.holdAt) return;
        if (idx === opts.failAt) {
          onLine('FAILED The program could not make this part.');
          finish({ code: 1, couldNotStart: false });
          return;
        }
        await standIn(call.picture, call.out, call.frames);
        onLine(`DONE ${call.out} ${call.frames}`);
        finish({ code: 0, couldNotStart: false });
      })();
      return {
        kill: () => {
          if (idx === opts.holdAt) finish({ code: -15, couldNotStart: false });
          return true;
        },
        exited,
      };
    },
  };
}

function envWith(program: ClipProgram | null): ClipEnv {
  return {
    readProject,
    readAsset,
    changeProject: (id, req) => changeProject(id, req),
    storeAsset,
    workDirOf: (id) => path.join(process.env.CODOPTIC_STATE_DIR!, 'work', id),
    program: async () => program,
    stopPictures: async () => undefined,
    memoryGb: async () => 64,
    freeBytes: async () => 50 * 1024 ** 3,
  };
}

/** A film with one 8-second shot whose still is a real picture, so the stand-in can draw from it. */
async function filmWithShot(): Promise<{ project: Project; shotId: string }> {
  let p = await createProject({ idea: 'A bakery opens on Main Street at dawn.' });
  const added = await changeProject(p.id, { rev: p.rev, requestId: `add-${++seq}`, by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'A bakery counter.', action: 'The baker lifts a tray.', seconds: 8, move: 'push_in' } }] });
  if (!added.ok) throw new Error(added.error);
  p = added.project;
  const shotId = p.shots[0]!.id;
  const picPath = path.join(root, `still-${seq}.png`);
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=24`, '-frames:v', '1', picPath]);
  const stored = await storeAsset(p.id, 'picture', new Uint8Array(await fs.readFile(picPath)));
  if (!stored.ok) throw new Error(stored.reason);
  const took = await changeProject(p.id, { rev: p.rev, requestId: `take-${++seq}`, by: 'person', ops: [{ op: 'add_take', shot: shotId, use: true, take: { id: 'stillone', kind: 'still', asset: stored.hash, mime: stored.mime, width: W, height: H, by: 'test', prompt: 'x', costCents: 0, at: 1 } }] });
  if (!took.ok) throw new Error(took.error);
  return { project: took.project, shotId };
}

function jobFor(project: Project, shotId: string, parts: number): StoredJob {
  return { id: `job${++seq}abcdef`, project: project.id, kind: 'clip', shot: shotId, format: '16:9', state: 'running', progress: null, says: '', at: 1, by: 'person', parts } as StoredJob;
}

async function waitFor(check: () => boolean, ms = 20_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The grey frames of a video, for a seam check. */
async function greyFrames(file: string): Promise<Uint8Array[]> {
  const { stdout } = await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-i', file, '-vf', 'format=gray', '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  const buf = stdout as unknown as Buffer;
  const size = W * H;
  const out: Uint8Array[] = [];
  for (let i = 0; i + size <= buf.length; i += size) out.push(new Uint8Array(buf.subarray(i, i + size)));
  return out;
}
const change = (a: Uint8Array, b: Uint8Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!);
  return s / a.length;
};

describe.skipIf(!haveFfmpeg)('a shot made in parts', () => {
  it('makes each part from the last good frame of the one before, and joins them into one take', async () => {
    const { project, shotId } = await filmWithShot();
    const calls: Call[] = [];
    const ctrl = new AbortController();
    const run = makeClip(envWith(stubProgram(calls)));
    const outcome = await run(jobFor(project, shotId, 2), { signal: ctrl.signal, says: async () => undefined });
    expect(outcome).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(2);
    expect(path.basename(calls[1]!.picture)).toBe('last-0.png');
    const after = (await readProject(project.id))!;
    const take = after.shots[0]!.takes.find((t) => t.kind === 'clip')!;
    const frames = framesForParts(planParts(8));
    expect(take.seconds).toBeCloseTo((frames[0]! + frames[1]!) / 24, 2);
    expect(take.camera).toBe('steady');
  }, 120_000);

  it('keeps the finished parts on Stop, and the next Make carries on from the next part', async () => {
    const { project, shotId } = await filmWithShot();
    const first: Call[] = [];
    const ctrl = new AbortController();
    const pending = makeClip(envWith(stubProgram(first, { holdAt: 1 })))(jobFor(project, shotId, 2), { signal: ctrl.signal, says: async () => undefined });
    await waitFor(() => first.length === 2);
    ctrl.abort();
    expect(await pending).toMatchObject({ ok: false, says: expect.stringMatching(/Stopped\. The finished parts are kept/) });

    const second: Call[] = [];
    const again = await makeClip(envWith(stubProgram(second)))(jobFor(project, shotId, 2), { signal: new AbortController().signal, says: async () => undefined });
    expect(again).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    // Only the part that was not finished is made again, from the last good frame.
    expect(second).toHaveLength(1);
    expect(path.basename(second[0]!.picture)).toBe('last-0.png');
  }, 120_000);

  it('uses the finished parts when a later part fails, and says the rest is a slow move', async () => {
    const { project, shotId } = await filmWithShot();
    const calls: Call[] = [];
    const outcome = await makeClip(envWith(stubProgram(calls, { failAt: 1 })))(jobFor(project, shotId, 2), { signal: new AbortController().signal, says: async () => undefined });
    expect(outcome).toEqual({ ok: true, note: 'Made 1 of 2 clips. The rest of the shot is a slow move.', clipSeconds: expect.any(Number) });
    const take = (await readProject(project.id))!.shots[0]!.takes.find((t) => t.kind === 'clip')!;
    expect(take.seconds!).toBeLessThan(8);
  }, 120_000);

  it('joins the parts with no repeated frame at the seam: the step there is a normal step', async () => {
    const { project, shotId } = await filmWithShot();
    const outcome = await makeClip(envWith(stubProgram([])))(jobFor(project, shotId, 2), { signal: new AbortController().signal, says: async () => undefined });
    expect(outcome).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    const take = (await readProject(project.id))!.shots[0]!.takes.find((t) => t.kind === 'clip')!;
    const file = (await readAsset(project.id, take.asset))!.path;
    const frames = await greyFrames(file);
    const boundary = framesForParts(planParts(8))[0]!;
    const steps: number[] = [];
    for (let i = 1; i < frames.length; i++) if (i !== boundary) steps.push(change(frames[i]!, frames[i - 1]!));
    const typical = steps.slice().sort((a, b) => a - b)[Math.floor(steps.length / 2)]!;
    const seam = change(frames[boundary]!, frames[boundary - 1]!);
    expect(typical).toBeGreaterThan(0);
    expect(seam).toBeGreaterThan(0);
    expect(seam).toBeLessThan(typical * 3);
  }, 120_000);
});
