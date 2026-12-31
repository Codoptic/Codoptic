// @vitest-environment node
/** Try again, approval, and where a picture lands: it answers at once, saves beside the first picture under a fresh name, and a paid
 * try again waits for a yes. Every provider here is a fake. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODELS, chooseRoute } from '@/lib/media/catalog';
import { createJob, type RunnerDeps } from '@/lib/media/runner';
import { JobStore, type JobRecord } from '@/lib/media/store';
import type { ImageRequest, ProviderCall } from '@/lib/media/types';
import { findRunPicture } from '@/lib/media/runPictures';
import { approveAndStart, deliver, tryAgain } from '../pictureDelivery';
import { appendEntry, readThread } from '@/lib/tic/store';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
let root: string;
let project: string;
let gate: Promise<void>;
let open: () => void;
let calls: number;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'picture-delivery-'));
  project = path.join(root, 'project');
  mkdirSync(path.join(project, 'images'), { recursive: true });
  writeFileSync(path.join(project, 'images', 'fox.png'), 'the first picture, kept');
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  process.env.CODOPTIC_TIC_FILES = path.join(root, 'tic');
  gate = new Promise<void>((resolve) => { open = resolve; });
  calls = 0;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  delete process.env.CODOPTIC_TIC_FILES;
  rmSync(root, { recursive: true, force: true });
});

const localModel = MODELS.find((m) => m.id === 'local/z-image-turbo')!;
const paidModel = MODELS.find((m) => m.tier === 'paid')!;
const available = { key: () => 'k', localEndpoint: 'http://127.0.0.1:5555' };

function deps(store: JobStore, held: boolean): RunnerDeps & { availability: typeof available } {
  return {
    store,
    keyOf: () => 'k',
    baseUrlOf: () => 'http://127.0.0.1:5555',
    availability: available,
    adapters: {
      local: {
        provider: 'local',
        generate: async () => {
          calls += 1;
          if (held) await gate;
          return [PNG];
        },
      },
      openai: {
        provider: 'openai',
        generate: async () => {
          calls += 1;
          return [PNG];
        },
      },
    } as unknown as RunnerDeps['adapters'],
  } as RunnerDeps & { availability: typeof available };
}

async function previousJob(store: JobStore, destination: JobRecord['destination'], model = localModel.id): Promise<JobRecord> {
  const req: ImageRequest = { prompt: 'a fox in the snow', op: 'generate', count: 1, references: [], format: 'png', model };
  const route = chooseRoute({ op: 'generate', references: [], count: 1, model }, available);
  if ('error' in route) throw new Error(route.error);
  const job = await createJob(deps(store, false), req, route, 'code');
  const saved = { ...job, status: 'done' as const, progress: 'Done.', destination, outputs: [] };
  await store.save(saved);
  return saved;
}

async function waitForDone(store: JobStore, id: string): Promise<JobRecord> {
  for (let i = 0; i < 200; i += 1) {
    const job = await store.load(id);
    if (job && ['done', 'failed', 'refused', 'cancelled'].includes(job.status) && job.progress !== 'Waiting for its turn.') return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the job did not finish');
}

describe('try again', () => {
  it('answers at once with the new job, while the picture is still being made', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const previous = await previousJob(store, { kind: 'tic', ticId: 'tic-x' });
    const result = await tryAgain(deps(store, true), previous);
    expect(result.needsApproval).toBe(false);
    expect(result.job.id).not.toBe(previous.id);
    expect(await store.load(result.job.id)).not.toBeNull();
    open();
    const done = await waitForDone(store, result.job.id);
    expect(done.status).toBe('done');
  });

  it('saves the new picture beside the first one under a fresh name, and records it for the run', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const previous = await previousJob(store, { kind: 'code', rootPath: project, runId: 'run-fox-001', rel: 'images/fox.png' });
    const result = await tryAgain(deps(store, false), previous);
    const done = await waitForDone(store, result.job.id);
    expect(done.status).toBe('done');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readFileSync(path.join(project, 'images', 'fox.png'), 'utf8')).toBe('the first picture, kept');
    expect(existsSync(path.join(project, 'images', 'fox-2.png'))).toBe(true);
    expect(findRunPicture('run-fox-001', recordedId('run-fox-001', 'images/fox-2.png'))).not.toBeNull();
  });

  it('a paid try again shows its cost and waits for a yes, and does not send anything by itself', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const previous = await previousJob(store, { kind: 'tic', ticId: 'tic-x' }, paidModel.id);
    const result = await tryAgain(deps(store, false), previous);
    expect(result.needsApproval).toBe(true);
    expect(result.job.status).toBe('needs_approval');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(0);
    const started = await approveAndStart(deps(store, false), result.job.id);
    expect(started.status).toBe('queued');
    const done = await waitForDone(store, result.job.id);
    expect(done.status).toBe('done');
    expect(calls).toBe(1);
  });

  it('a Tic picture made again is saved in the Tic folder, named from what was asked', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const previous = await previousJob(store, { kind: 'tic', ticId: 'tic-x' });
    const result = await tryAgain(deps(store, false), previous);
    const done = await waitForDone(store, result.job.id);
    await deliver(store, done);
    // The file is named from what was asked, not from the job id.
    expect(existsSync(path.join(root, 'tic', 'images', 'a-fox-in-the-snow.png'))).toBe(true);
  });
});

describe('Tic pictures', () => {
  it('a picture made again is added to its message as the next version, with its own file card', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const ticId = 'tic-versions';
    const first = await previousJob(store, { kind: 'tic', ticId });
    const entry = await appendEntry(ticId, { role: 'tool', text: '', files: [{ path: `images/${first.id}-1.png`, mime: 'image/png', name: `${first.id}-1.png`, job: first.id }] });
    const result = await tryAgain(deps(store, false), first);
    // The background run saves the version once it is made: the test waits for that, and does not save it a second time.
    let files: string[] = [];
    for (let i = 0; i < 200 && files.length < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      files = ((await readThread(ticId)).find((item) => item.id === entry.id)?.files ?? []).map((file) => file.job ?? '');
    }
    expect(files).toEqual([first.id, result.job.id]);
    const version = ((await readThread(ticId)).find((item) => item.id === entry.id)?.files ?? [])[1];
    expect(version?.from).toBe(first.id);
    expect(version?.name).toMatch(/^a-fox-in-the-snow(-\d+)?\.png$/);
    // The job is marked delivered only after its picture is in the chat, so the mark comes a moment later.
    await vi.waitFor(async () => expect((await store.load(result.job.id))?.delivered).toBe(true), { timeout: 5_000, interval: 10 });
  });

  it('a private chat is tried again with a local model, even when the first picture was paid', async () => {
    const store = new JobStore(path.join(root, 'state', 'media'));
    const previous = await previousJob(store, { kind: 'tic', ticId: 'tic-private', private: true }, paidModel.id);
    const result = await tryAgain(deps(store, false), previous);
    expect(result.job.tier).toBe('local');
    expect(result.job.model).toBe(localModel.id);
    expect(result.needsApproval).toBe(false);
    await waitForDone(store, result.job.id);
  });
});

/** The picture id the run record gave to a file: the record is the source, so the test reads it back the same way. */
function recordedId(runId: string, rel: string): string {
  const file = path.join(root, 'state', 'media', 'code-runs', runId, 'pictures.json');
  const entries = JSON.parse(readFileSync(file, 'utf8')) as Array<{ id: string; rel: string }>;
  return entries.find((entry) => entry.rel === rel)!.id;
}
