import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JobQueue, type JobEnv, type StillResult } from '../jobs';
import { changeProject, createProject, readProject, storeAsset } from '../store';
import type { Job, Project } from '../types';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let root = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);
let seq = 0;

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'jobs-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  await fs.rm(path.join(root, 'costudio'), { recursive: true, force: true });
});

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** An environment with the real store and a picture maker the test controls. */
function env(still: JobEnv['still'], slots = 2): JobEnv {
  return {
    root: path.join(root, 'costudio'),
    readProject: readProject,
    changeProject: changeProject as JobEnv['changeProject'],
    storeAsset: storeAsset as JobEnv['storeAsset'],
    still,
    pictureSlots: async () => slots,
  };
}

async function filmWithShots(n: number): Promise<{ project: Project; shotIds: string[] }> {
  let p = await createProject({ idea: 'A bakery opens on Main Street at dawn.' });
  const shotIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await changeProject(p.id, { rev: p.rev, requestId: `add-${++seq}`, by: 'person', ops: [{ op: 'add_shot', shot: { picture: `shot ${i + 1}`, seconds: 4 } }] });
    if (!r.ok) throw new Error(r.error);
    p = r.project;
    shotIds.push(p.shots[p.shots.length - 1]!.id);
  }
  return { project: p, shotIds };
}

async function waitFor(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const okStill = async (): Promise<StillResult> => ({ ok: true, bytes: png, by: 'test:fake' });

describe('still jobs', () => {
  it('makes a picture, keeps it as a take of its shot and uses it', async () => {
    const { project, shotIds } = await filmWithShots(1);
    const queue = new JobQueue(env(okStill));
    await queue.start();
    const job = await queue.enqueue('still', project.id, { shot: shotIds[0], by: 'person' });
    if (!('id' in job)) throw new Error(job.error);
    await waitFor(async () => (await queue.get(job.id))?.state === 'done');
    const now = await readProject(project.id);
    expect(now!.shots[0]!.takes).toHaveLength(1);
    expect(now!.shots[0]!.still).toBe(now!.shots[0]!.takes[0]!.id);
    expect(now!.shots[0]!.takes[0]!.by).toBe('test:fake');
  });

  it('ends with the one plain line from the picture route when it fails', async () => {
    const { project, shotIds } = await filmWithShots(1);
    const queue = new JobQueue(env(async () => ({ ok: false, says: 'No free picture route is set up. Add a free or local picture model in Settings.' })));
    await queue.start();
    const job = await queue.enqueue('still', project.id, { shot: shotIds[0], by: 'agent' });
    if (!('id' in job)) throw new Error(job.error);
    await waitFor(async () => (await queue.get(job.id))?.state === 'failed');
    expect((await queue.get(job.id))!.says).toBe('No free picture route is set up. Add a free or local picture model in Settings.');
  });

  it('runs at most two pictures at once, and one when the picture route is local', async () => {
    const { project, shotIds } = await filmWithShots(3);
    const holds = [gate(), gate(), gate()];
    let started = 0;
    const queue = new JobQueue(
      env(async () => {
        const g = holds[started++]!;
        await g.promise;
        return { ok: true, bytes: png, by: 'test:fake' };
      }, 2),
    );
    await queue.start();
    for (const shot of shotIds) await queue.enqueue('still', project.id, { shot, by: 'person' });
    await waitFor(() => started === 2);
    expect(started).toBe(2);
    holds[0]!.open();
    await waitFor(() => started === 3);
    holds[1]!.open();
    holds[2]!.open();

    const local = new JobQueue(
      env(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true, bytes: png, by: 'test:local' };
      }, 1),
    );
    await local.start();
    const a = await local.enqueue('still', project.id, { shot: shotIds[0], by: 'person' });
    const b = await local.enqueue('still', project.id, { shot: shotIds[1], by: 'person' });
    if (!('id' in a) || !('id' in b)) throw new Error('enqueue failed');
    await waitFor(async () => (await local.get(a.id))?.state === 'running');
    expect((await local.get(b.id))?.state).toBe('waiting');
    await waitFor(async () => (await local.get(b.id))?.state === 'done', 5000);
  });

  it('starts a picture asked for after a clip that is still waiting for its turn', async () => {
    const { project, shotIds } = await filmWithShots(3);
    const queue = new JobQueue(env(async () => ({ ok: true, bytes: png, by: 'test:fake' }), 2));
    await queue.start();
    const hold = gate();
    let clips = 0;
    queue.registerRunner('clip', async () => {
      clips += 1;
      await hold.promise;
      return { ok: true };
    });
    for (const shot of shotIds) {
      const still = await queue.enqueue('still', project.id, { shot, by: 'person' });
      if (!('id' in still)) throw new Error(still.error);
      await waitFor(() => queue.get(still.id)?.state === 'done');
    }
    const first = await queue.enqueue('clip', project.id, { shot: shotIds[0], by: 'person' });
    const second = await queue.enqueue('clip', project.id, { shot: shotIds[1], by: 'person' });
    if (!('id' in first) || !('id' in second)) throw new Error('enqueue failed');
    await waitFor(() => clips === 1);
    const later = await queue.enqueue('still', project.id, { shot: shotIds[2], by: 'person' });
    if (!('id' in later)) throw new Error(later.error);
    await waitFor(() => queue.get(later.id)?.state === 'done');
    expect(queue.get(second.id)?.state).toBe('waiting');
    hold.open();
    await waitFor(() => queue.get(second.id)?.state === 'done');
  });

  it('stops a waiting job so it never runs, and a running one at once', async () => {
    const { project, shotIds } = await filmWithShots(2);
    const hold = gate();
    let signalSeen = false;
    let makerStarted = false;
    const queue = new JobQueue(
      env(async (signal) => {
        makerStarted = true;
        signal.addEventListener('abort', () => (signalSeen = true));
        await hold.promise;
        return { ok: true, bytes: png, by: 'test:fake' };
      }, 1),
    );
    await queue.start();
    const running = await queue.enqueue('still', project.id, { shot: shotIds[0], by: 'person' });
    const waiting = await queue.enqueue('still', project.id, { shot: shotIds[1], by: 'person' });
    if (!('id' in running) || !('id' in waiting)) throw new Error('enqueue failed');
    await waitFor(() => makerStarted);
    await queue.stop(waiting.id);
    await queue.stop(running.id);
    expect((await queue.get(waiting.id))!.state).toBe('stopped');
    expect((await queue.get(running.id))!.state).toBe('stopped');
    expect(signalSeen).toBe(true);
    hold.open();
    await new Promise((r) => setTimeout(r, 20));
    expect((await readProject(project.id))!.shots.every((s) => s.takes.length === 0)).toBe(true);
  });

  it('picks up after a restart: a job that was running is waiting again and then finishes', async () => {
    const { project, shotIds } = await filmWithShots(1);
    const dir = path.join(root, 'costudio', 'jobs');
    await fs.mkdir(dir, { recursive: true });
    const stored = {
      id: 'aaaaaaaaaaaaaaaa',
      project: project.id,
      kind: 'still',
      shot: shotIds[0],
      format: '16:9',
      state: 'running',
      progress: null,
      says: 'Making the picture.',
      at: Date.now(),
      by: 'person',
    };
    await fs.writeFile(path.join(dir, `${stored.id}.json`), JSON.stringify(stored));
    const queue = new JobQueue(env(okStill));
    await queue.start();
    await waitFor(async () => (await queue.get(stored.id))?.state === 'done');
    expect((await readProject(project.id))!.shots[0]!.takes).toHaveLength(1);
  });

  it('lists a film\'s jobs and sends each change to a screen', async () => {
    const { project, shotIds } = await filmWithShots(1);
    const queue = new JobQueue(env(okStill));
    await queue.start();
    const seen: Job['state'][] = [];
    const off = queue.onJobChange(project.id, (j) => seen.push(j.state));
    await queue.enqueue('still', project.id, { shot: shotIds[0], by: 'person' });
    await waitFor(() => seen.includes('done'));
    off();
    expect(queue.list(project.id)).toHaveLength(1);
    expect(seen[0]).toBe('waiting');
  });
});

describe('other kinds', () => {
  it('runs a film only once a runner is registered for it, and says so when none is', async () => {
    const { project } = await filmWithShots(1);
    const queue = new JobQueue(env(okStill));
    await queue.start();
    // A shot without a picture cannot be filmed, and the answer names it instead of failing later.
    expect(await queue.enqueue('film', project.id, { by: 'person' })).toEqual({ error: `Make a picture first for: ${project.shots[0]!.name}.` });
    const still = await queue.enqueue('still', project.id, { shot: project.shots[0]!.id, by: 'person' });
    if (!('id' in still)) throw new Error(still.error);
    await waitFor(async () => (await queue.get(still.id))?.state === 'done');

    const none = await queue.enqueue('film', project.id, { by: 'person' });
    if (!('id' in none)) throw new Error(none.error);
    await waitFor(async () => (await queue.get(none.id))?.state === 'failed');
    expect((await queue.get(none.id))!.says).toBe('The film maker is not set up yet.');

    queue.registerRunner('film', async () => ({ ok: true, result: { asset: 'a'.repeat(64), seconds: 12, bytes: 1000 } }));
    const later = await queue.enqueue('film', project.id, { by: 'person' });
    if (!('id' in later)) throw new Error(later.error);
    await waitFor(async () => (await queue.get(later.id))?.state === 'done');
    expect((await queue.get(later.id))!.result).toEqual({ asset: 'a'.repeat(64), seconds: 12, bytes: 1000 });
  });

  it('refuses to queue a still for a shot the film does not have', async () => {
    const { project } = await filmWithShots(1);
    const queue = new JobQueue(env(okStill));
    await queue.start();
    expect(await queue.enqueue('still', project.id, { shot: 'nope', by: 'person' })).toEqual({ error: 'There is no shot "nope" in this film.' });
  });
});
