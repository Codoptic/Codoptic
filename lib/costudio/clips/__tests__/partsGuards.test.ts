// @vitest-environment node
/**
 * Guards for parts: a stopped shot is joined again only when nothing it is made from has changed and every part file is still there;
 * the progress across a shot never goes back; a frame that cannot be read is a later part that failed; and another job waiting for
 * the heavy lock goes between two parts. The clip program is a stand-in, as in partsRun.test.ts.
 */
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ffmpegPath } from '../../exec';
import { changeProject, createProject, readAsset, readProject, storeAsset } from '../../store';
import type { Project } from '../../types';
import type { StoredJob } from '../../jobs';
import { makeClip, type ClipEnv, type ClipProgram } from '../job';
import { lastFrame } from '../partFiles';
import { withHeavyLock } from '../heavy';

const haveFfmpeg = (() => {
  try {
    return existsSync(ffmpegPath());
  } catch {
    return false;
  }
})();

vi.mock('../partFiles', async (importOriginal) => {
  const real = await importOriginal<typeof import('../partFiles')>();
  return { ...real, lastFrame: vi.fn(real.lastFrame) };
});

const exec = promisify(execFile);
const W = 160;
const H = 90;
const DROP = 4;
let root = '';
let seq = 0;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-parts-guards-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  process.env.CODOPTIC_STATE_DIR = await fs.mkdtemp(path.join(root, 'case-'));
});

async function standIn(picture: string, out: string, frames: number): Promise<void> {
  const zoom = "z='1+0.01*(on-3)*gte(on\\,4)':d=1:s=" + W + 'x' + H + ':fps=24';
  await exec(ffmpegPath(), ['-hide_banner', '-v', 'error', '-y', '-loop', '1', '-i', picture, '-vf', `scale=${W}:${H},zoompan=${zoom},trim=start_frame=${DROP},setpts=PTS-STARTPTS`, '-frames:v', String(frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
}

interface Call { picture: string; out: string; frames: number }
interface StubOpts { holdAt?: number; onCall?: (idx: number) => void }
function stubProgram(calls: Call[], opts: StubOpts = {}): ClipProgram {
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
      opts.onCall?.(idx);
      let finish!: (end: { code: number | null; couldNotStart: boolean }) => void;
      const exited = new Promise<{ code: number | null; couldNotStart: boolean }>((resolve) => (finish = resolve));
      void (async () => {
        if (idx === opts.holdAt) return;
        onLine('PROGRESS 0.5 Drawing the frames.');
        await standIn(call.picture, call.out, call.frames);
        onLine('PROGRESS 0.9 Matching the colours.');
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

function envWith(program: ClipProgram): ClipEnv {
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

async function filmWithShot(seconds = 8): Promise<{ project: Project; shotId: string }> {
  let p = await createProject({ idea: 'A bakery opens on Main Street at dawn.' });
  const added = await changeProject(p.id, { rev: p.rev, requestId: `add-${++seq}`, by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'A bakery counter.', action: 'The baker lifts a tray.', seconds, move: 'push_in' } }] });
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

function jobFor(project: Project, shotId: string, parts: number, format = '16:9'): StoredJob {
  return { id: `job${++seq}abcdef`, project: project.id, kind: 'clip', shot: shotId, format, state: 'running', progress: null, says: '', at: 1, by: 'person', parts } as StoredJob;
}

const quiet = { signal: new AbortController().signal, says: async () => undefined };

/** Makes the first part, then is stopped while the second is made: the finished part is kept. */
async function stopAfterFirstPart(project: Project, shotId: string): Promise<void> {
  const calls: Call[] = [];
  const ctrl = new AbortController();
  const pending = makeClip(envWith(stubProgram(calls, { holdAt: 1 })))(jobFor(project, shotId, 2), { signal: ctrl.signal, says: async () => undefined });
  await vi.waitFor(() => expect(calls.length).toBe(2));
  ctrl.abort();
  await pending;
}

async function partsDir(project: Project, shotId: string): Promise<string> {
  return path.join(process.env.CODOPTIC_STATE_DIR!, 'work', project.id, 'clip-parts', shotId);
}

describe.skipIf(!haveFfmpeg)('a stopped shot is joined again only when it is unchanged', () => {
  it('resumes when nothing changed (a guard: the finished part is kept)', async () => {
    const { project, shotId } = await filmWithShot();
    await stopAfterFirstPart(project, shotId);
    const calls: Call[] = [];
    expect(await makeClip(envWith(stubProgram(calls)))(jobFor(project, shotId, 2), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(1);
  }, 120_000);

  it('starts afresh when the words have changed', async () => {
    const { project, shotId } = await filmWithShot();
    await stopAfterFirstPart(project, shotId);
    const now = (await readProject(project.id))!;
    const changed = await changeProject(project.id, { rev: now.rev, requestId: `words-${++seq}`, by: 'person', ops: [{ op: 'set_shot', id: shotId, fields: { action: 'The baker drops a tray.' } }] });
    if (!changed.ok) throw new Error(changed.error);
    const calls: Call[] = [];
    expect(await makeClip(envWith(stubProgram(calls)))(jobFor(changed.project, shotId, 2), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(2);
  }, 120_000);

  it('starts afresh when the length has changed', async () => {
    const { project, shotId } = await filmWithShot();
    await stopAfterFirstPart(project, shotId);
    const now = (await readProject(project.id))!;
    const changed = await changeProject(project.id, { rev: now.rev, requestId: `secs-${++seq}`, by: 'person', ops: [{ op: 'set_shot', id: shotId, fields: { seconds: 6 } }] });
    if (!changed.ok) throw new Error(changed.error);
    const calls: Call[] = [];
    expect(await makeClip(envWith(stubProgram(calls)))(jobFor(changed.project, shotId, 2), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(2);
  }, 120_000);

  it('starts afresh when the format has changed to one of the same size', async () => {
    const { project, shotId } = await filmWithShot();
    await stopAfterFirstPart(project, shotId);
    const calls: Call[] = [];
    expect(await makeClip(envWith(stubProgram(calls)))(jobFor(project, shotId, 2, '4:5'), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(2);
  }, 120_000);

  it('starts afresh when a finished part file is missing', async () => {
    const { project, shotId } = await filmWithShot();
    await stopAfterFirstPart(project, shotId);
    await fs.rm(path.join(await partsDir(project, shotId), 'part-0.mp4'));
    const calls: Call[] = [];
    expect(await makeClip(envWith(stubProgram(calls)))(jobFor(project, shotId, 2), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    expect(calls).toHaveLength(2);
  }, 120_000);
});

describe.skipIf(!haveFfmpeg)('progress across a shot', () => {
  it('never goes back from one part to the next', async () => {
    const { project, shotId } = await filmWithShot(12);
    const seen: number[] = [];
    await makeClip(envWith(stubProgram([])))(jobFor(project, shotId, 3), { signal: new AbortController().signal, says: async (_line, progress) => { if (progress !== null && progress !== undefined) seen.push(progress); } });
    expect(seen.length).toBeGreaterThan(4);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]! - 1e-9);
    expect(Math.max(...seen)).toBeLessThanOrEqual(1);
  }, 120_000);
});

describe.skipIf(!haveFfmpeg)('a frame that cannot be read', () => {
  it('is a later part that failed: the finished parts are used and the rest is a slow move', async () => {
    const { project, shotId } = await filmWithShot();
    vi.mocked(lastFrame).mockRejectedValueOnce(new Error('The last frame could not be read.'));
    const outcome = await makeClip(envWith(stubProgram([])))(jobFor(project, shotId, 2), quiet);
    expect(outcome).toEqual({ ok: true, note: 'Made 1 of 2 clips. The rest of the shot is a slow move.', clipSeconds: expect.any(Number) });
    const take = (await readProject(project.id))!.shots[0]!.takes.find((t) => t.kind === 'clip')!;
    expect(take.seconds!).toBeLessThan(8);
  }, 120_000);
});

describe.skipIf(!haveFfmpeg)('a picture or clip waiting for the heavy lock', () => {
  it('goes between two parts of a shot', async () => {
    const { project, shotId } = await filmWithShot();
    const order: string[] = [];
    let other: Promise<unknown> | null = null;
    const calls: Call[] = [];
    const program = stubProgram(calls, {
      onCall: (idx) => {
        order.push(`part ${idx}`);
        if (idx === 0) other = withHeavyLock(async () => void order.push('other job'));
      },
    });
    expect(await makeClip(envWith(program))(jobFor(project, shotId, 2), quiet)).toEqual({ ok: true, clipSeconds: expect.any(Number) });
    await other;
    expect(order).toEqual(['part 0', 'other job', 'part 1']);
  }, 120_000);
});
