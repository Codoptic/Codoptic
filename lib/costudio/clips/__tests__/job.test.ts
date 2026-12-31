// @vitest-environment node
/** The clip job end to end on the real film store, with a fake child program: the queue's rules, the take it adds, Stop, failure and a stale revision. */
import { availableGb, MEMORY_LOW } from '../freeMemory';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JobQueue, type JobEnv, type StoredJob } from '../../jobs';
import { changeProject, createProject, readAsset, readProject, storeAsset, type ChangeOutcome } from '../../store';
import type { Project } from '../../types';
import { CLIP_MODEL } from '../plan';
import { makeClip, type ClipEnv } from '../job';
import { withHeavyLock } from '../heavy';
import type { ClipSpawn } from '../clipChild';
import { CLIP_NOT_SET_UP } from '../view';

const SCRATCH = path.join(os.tmpdir(), 'clip-job-tests');
let root = '';
const still = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);
let seq = 0;
/** The start of an MP4 file, enough for the store to know it is a video. */
const MP4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'job-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
// Each test gets its own state folder, so a job left running by an earlier test never writes into a folder another test removed.
beforeEach(async () => {
  process.env.CODOPTIC_STATE_DIR = await fs.mkdtemp(path.join(root, 'case-'));
});

const tick = () => new Promise((r) => setTimeout(r, 5));
async function waitFor(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await tick();
  }
}

/** A film with one shot that has a still chosen. The still's own file is stored, as the picture route would store it. */
async function filmWithStill(shotFields: Record<string, unknown> = {}): Promise<{ project: Project; shotId: string; stillPath: string }> {
  let p = await createProject({ idea: 'A bakery opens on Main Street at dawn.' });
  const added = await changeProject(p.id, {
    rev: p.rev,
    requestId: `add-${++seq}`,
    by: 'person',
    ops: [{ op: 'add_shot', shot: { picture: 'A bakery counter at dawn.', action: 'The baker lifts a tray.', seconds: 4, move: 'push_in', ...shotFields } }],
  });
  if (!added.ok) throw new Error(added.error);
  p = added.project;
  const shotId = p.shots[0]!.id;
  const stored = await storeAsset(p.id, 'picture', still);
  if (!stored.ok) throw new Error(stored.reason);
  const took = await changeProject(p.id, {
    rev: p.rev,
    requestId: `take-${++seq}`,
    by: 'person',
    ops: [{ op: 'add_take', shot: shotId, use: true, take: { id: 'stillone', kind: 'still', asset: stored.hash, mime: stored.mime, width: 1920, height: 1080, by: 'test', prompt: 'x', costCents: 0, at: 1 } }],
  });
  if (!took.ok) throw new Error(took.error);
  const asset = await readAsset(p.id, stored.hash);
  return { project: took.project, shotId, stillPath: asset!.path };
}

interface Seen { command: string; args: string[]; kills: NodeJS.Signals[]; order: string[] }
/** A child that prints the given lines, writes the clip file when it is asked to, and ends; or holds until it is stopped. */
function fakeChild(seen: Seen, opts: { lines: string[]; writeClip?: Uint8Array; hold?: boolean }): ClipSpawn {
  return (command, args, onLine) => {
    seen.command = command;
    seen.args = args;
    seen.order.push('spawn');
    let finish!: (end: { code: number | null; couldNotStart: boolean }) => void;
    const exited = new Promise<{ code: number | null; couldNotStart: boolean }>((resolve) => (finish = resolve));
    const kill = (signal: NodeJS.Signals) => {
      seen.kills.push(signal);
      finish({ code: null, couldNotStart: false });
      return true;
    };
    setTimeout(async () => {
      if (opts.writeClip) await fs.writeFile(args[args.indexOf('--out') + 1]!, opts.writeClip);
      for (const line of opts.lines) {
        onLine(line);
        await tick();
      }
      if (!opts.hold) finish({ code: 0, couldNotStart: false });
    }, 5);
    return { kill, exited };
  };
}

function clipEnv(overrides: Partial<ClipEnv> & { spawn?: ClipSpawn; seen?: Seen } = {}): ClipEnv {
  const seen = overrides.seen ?? { command: '', args: [], kills: [], order: [] };
  return {
    readProject,
    readAsset: readAsset as ClipEnv['readAsset'],
    changeProject: changeProject as ClipEnv['changeProject'],
    storeAsset: storeAsset as ClipEnv['storeAsset'],
    workDirOf: (id) => path.join(root, 'costudio', 'work', id),
    stopPictures: async () => {
      seen.order.push('stopPictures');
    },
    // Fixed, so the words do not depend on the machine the tests run on.
    memoryGb: async () => 64,
    program: async () => ({ modelDir: path.join(root, 'model'), tokenizerDir: path.join(root, 'words'), python: '/venv/bin/python', script: '/runner/clipRunner.py', spawn: overrides.spawn ?? fakeChild(seen, { lines: [] }) }),
    ...overrides,
  };
}

function queueWith(env: ClipEnv, gateReason: string | null = null): JobQueue {
  const jobEnv: JobEnv = {
    root: path.join(root, 'costudio'),
    readProject,
    changeProject: changeProject as JobEnv['changeProject'],
    storeAsset: storeAsset as JobEnv['storeAsset'],
    still: async () => ({ ok: false, says: 'not used' }),
    pictureSlots: async () => 2,
    clipGate: async () => gateReason,
  };
  const q = new JobQueue(jobEnv);
  q.registerRunner('clip', makeClip(env));
  return q;
}

async function finished(q: JobQueue, job: StoredJob | { error: string }): Promise<StoredJob> {
  if ('error' in job) throw new Error(job.error);
  await waitFor(() => ['done', 'failed', 'stopped'].includes(q.get(job.id)?.state ?? ''));
  return q.get(job.id)!;
}

describe('asking for a clip', () => {
  it('refuses a shot with no picture yet, in plain words, and queues nothing', async () => {
    let p = await createProject({ idea: 'A bakery.' });
    const added = await changeProject(p.id, { rev: p.rev, requestId: `a-${++seq}`, by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'A bakery counter.', seconds: 4 } }] });
    if (!added.ok) throw new Error(added.error);
    p = added.project;
    const q = queueWith(clipEnv());
    await q.start();
    const job = await q.enqueue('clip', p.id, { shot: p.shots[0]!.id, by: 'person' });
    expect(job).toEqual({ error: expect.stringContaining('Make the picture') });
    expect(q.list(p.id)).toHaveLength(0);
  });

  it('refuses while this Mac is not set up, with the plain line from the gate', async () => {
    const { project, shotId } = await filmWithStill();
    const q = queueWith(clipEnv(), CLIP_NOT_SET_UP);
    await q.start();
    expect(await q.enqueue('clip', project.id, { shot: shotId, by: 'person' })).toEqual({ error: CLIP_NOT_SET_UP });
  });

  it('refuses words that ask for a sexual picture, before anything starts', async () => {
    const { project, shotId } = await filmWithStill({ action: 'A nude woman turns around.' });
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const q = queueWith(clipEnv({ seen }));
    await q.start();
    const job = await q.enqueue('clip', project.id, { shot: shotId, by: 'person' });
    expect(job).toEqual({ error: expect.stringMatching(/Codoptic/) });
    expect(seen.order).toEqual([]);
  });
});

describe('making a clip', () => {
  it('makes the clip from the still and keeps it as a take in use, with its length, maker and the shot\'s own words', async () => {
    const { project, shotId, stillPath } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const clip = MP4;
    const spawn = fakeChild(seen, { lines: ['PROGRESS 0.500 Making the clip, step 2 of 3.', 'DONE CLIPFILE 97'], writeClip: clip });
    const q = queueWith(clipEnv({ spawn, seen }));
    await q.start();
    const job = await finished(q, await q.enqueue('clip', project.id, { shot: shotId, by: 'person' }));
    expect(job.says).toBe('Done.');
    expect(job.state).toBe('done');
    const now = (await readProject(project.id))!;
    const shot = now.shots[0]!;
    const take = shot.takes.find((t) => t.kind === 'clip')!;
    expect(shot.clip).toBe(take.id);
    expect(shot.still).toBe('stillone');
    expect(take).toMatchObject({ kind: 'clip', by: CLIP_MODEL.by, costCents: 0, width: 832, height: 480 });
    expect(take.seconds).toBeCloseTo(97 / 24, 6);
    expect(take.mime).toBeTruthy();
    // The take records the shot's own words, which the screens compare with the shot to say "older than its picture".
    expect(take.prompt).toBe(`${shot.picture}\n${shot.action}`);
    const args = seen.args;
    expect(args[args.indexOf('--picture') + 1]).toBe(stillPath);
    expect(args[args.indexOf('--frames') + 1]).toBe('101');
    expect(args[args.indexOf('--width') + 1]).toBe('832');
    expect(args[args.indexOf('--prompt') + 1]).toContain('The camera slowly pushes in.');
    expect(seen.order).toEqual(['stopPictures', 'spawn']);
    expect(seen.command).toBe('/venv/bin/python');
  });

  it("shows the program's progress line while it works", async () => {
    const { project, shotId } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const q = queueWith(clipEnv({ spawn: fakeChild(seen, { lines: ['PROGRESS 0.350 Making the clip, step 1 of 3.'], hold: true }), seen }));
    await q.start();
    const job = await q.enqueue('clip', project.id, { shot: shotId, by: 'person' });
    if ('error' in job) throw new Error(job.error);
    await waitFor(() => q.get(job.id)?.says === 'Making the clip, step 1 of 3.');
    expect(q.get(job.id)!.progress).toBe(0.35);
    await q.stop(job.id);
  });

  it('Stop ends the child at once, and the film keeps its picture with nothing added', async () => {
    const { project, shotId } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const q = queueWith(clipEnv({ spawn: fakeChild(seen, { lines: [], hold: true }), seen }));
    await q.start();
    const job = await q.enqueue('clip', project.id, { shot: shotId, by: 'person' });
    if ('error' in job) throw new Error(job.error);
    await waitFor(() => seen.order.includes('spawn'));
    await q.stop(job.id);
    await waitFor(() => seen.kills.length > 0);
    expect(seen.kills).toEqual(['SIGTERM']);
    expect(q.get(job.id)!.state).toBe('stopped');
    const shot = (await readProject(project.id))!.shots[0]!;
    expect(shot.clip).toBeNull();
    expect(shot.takes.filter((t) => t.kind === 'clip')).toHaveLength(0);
  });

  it("a failure keeps the film as it was, with the program's plain line", async () => {
    const { project, shotId } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const q = queueWith(clipEnv({ spawn: fakeChild(seen, { lines: ['FAILED The clip model ran out of memory.'] }), seen }));
    await q.start();
    const job = await finished(q, await q.enqueue('clip', project.id, { shot: shotId, by: 'person' }));
    expect(job.state).toBe('failed');
    expect(job.says).toBe('The clip model ran out of memory.');
    const shot = (await readProject(project.id))!.shots[0]!;
    expect(shot.clip).toBeNull();
    expect(shot.takes).toHaveLength(1);
  });

  it('says plainly when this Mac has no clip program to run', async () => {
    const { project, shotId } = await filmWithStill();
    const q = queueWith(clipEnv({ program: async () => null }));
    await q.start();
    const job = await finished(q, await q.enqueue('clip', project.id, { shot: shotId, by: 'person' }));
    expect(job.state).toBe('failed');
    expect(job.says).toBe(CLIP_NOT_SET_UP);
  });

  it('never starts while a local picture holds the heavy lock', async () => {
    const { project, shotId } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    let release!: () => void;
    const holder = withHeavyLock(() => new Promise<void>((resolve) => (release = resolve)));
    await tick();
    const q = queueWith(clipEnv({ spawn: fakeChild(seen, { lines: [] }), seen }));
    await q.start();
    const job = await q.enqueue('clip', project.id, { shot: shotId, by: 'person' });
    if ('error' in job) throw new Error(job.error);
    await tick();
    await tick();
    expect(seen.order).toEqual([]);
    release();
    await holder;
    await finished(q, job);
    expect(seen.order).toEqual(['stopPictures', 'spawn']);
  });

  it('reads the film again when it changed while the clip was made, as a still does', async () => {
    const { project, shotId } = await filmWithStill();
    const seen: Seen = { command: '', args: [], kills: [], order: [] };
    const clip = MP4;
    let stale = true;
    const env = clipEnv({
      spawn: fakeChild(seen, { lines: ['DONE CLIPFILE 97'], writeClip: clip }),
      seen,
      changeProject: (async (id: string, req: Parameters<typeof changeProject>[1]): Promise<ChangeOutcome> => {
        if (stale) {
          stale = false;
          return { ok: false, why: 'stale', error: 'changed' };
        }
        return changeProject(id, req);
      }) as ClipEnv['changeProject'],
    });
    const q = queueWith(env);
    await q.start();
    const job = await finished(q, await q.enqueue('clip', project.id, { shot: shotId, by: 'person' }));
    expect(job.state).toBe('done');
    expect((await readProject(project.id))!.shots[0]!.clip).not.toBeNull();
  });
});

describe('a Mac that is short of memory', () => {
  const vmStat = (free: number, inactive: number) => `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:  ${free}.\nPages active:  900000.\nPages inactive:  ${inactive}.\nPages speculative:  0.\nPages purgeable:  0.\n`;

  it('reads the memory that could be given to a clip', () => {
    expect(availableGb(vmStat(655360, 655360))).toBeCloseTo(20, 5);
    expect(availableGb('nothing useful')).toBeNull();
  });

  it('says why the clip is slow and what helps, on every step, and still makes it', async () => {
    const { project, shotId } = await filmWithStill();
    const heard: string[] = [];
    const env = clipEnv({ memoryGb: async () => 9, spawn: fakeChild({ command: '', args: [], kills: [], order: [] }, { lines: ['PROGRESS 0.400 Making the clip, step 1 of 3.'], hold: true }) });
    const stop = new AbortController();
    const running = makeClip(env)({ id: 'j1', kind: 'clip', project: project.id, shot: shotId, by: 'person' } as never, { signal: stop.signal, says: async (line: string) => void heard.push(line) } as never);
    await waitFor(() => heard.length >= 2);
    stop.abort();
    await running;
    expect(heard).toEqual([`Making the clip. ${MEMORY_LOW}`, `Making the clip, step 1 of 3. ${MEMORY_LOW}`]);
  });

  it('says nothing about memory when there is enough, or when it cannot be read', async () => {
    for (const memoryGb of [async () => 40, async () => null]) {
      const { project, shotId } = await filmWithStill();
      const heard: string[] = [];
      const stop = new AbortController();
      const running = makeClip(clipEnv({ memoryGb, spawn: fakeChild({ command: '', args: [], kills: [], order: [] }, { lines: [], hold: true }) }))({ id: 'j2', kind: 'clip', project: project.id, shot: shotId, by: 'person' } as never, { signal: stop.signal, says: async (line: string) => void heard.push(line) } as never);
      await waitFor(() => heard.length >= 1);
      stop.abort();
      await running;
      expect(heard).toEqual(['Making the clip.']);
    }
  });
});
