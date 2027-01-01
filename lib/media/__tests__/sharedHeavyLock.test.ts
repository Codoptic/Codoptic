// @vitest-environment node
/** A picture on this Mac and a clip share one heavy lock: the second waits, says so, and can be cancelled. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withHeavyLock } from '@/lib/costudio/clips/heavy';
import { MODELS } from '../catalog';
import { MANAGED_LOCAL } from '../localSetup';
import { cancelJob, createJob, runJob, type RunnerDeps } from '../runner';
import { JobStore } from '../store';
import type { ProviderAdapter } from '../types';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;
let saved: string | undefined;

beforeEach(async () => {
  saved = process.env.CODOPTIC_STATE_DIR;
  root = await mkdtemp(path.join(os.tmpdir(), 'heavy-lock-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
});

const model = MODELS.find((m) => m.id === 'local/z-image-turbo')!;
const route = { model, tier: 'local' as const, needsApproval: false, estimate: { count: 1, currency: 'USD' as const, totalUsd: 0, basis: 'free' } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function localDeps(store: JobStore, generate: () => Promise<Uint8Array[]> = async () => [PNG]) {
  let leases = 0;
  const adapter: ProviderAdapter = { provider: 'local', generate: async () => generate() };
  const deps: RunnerDeps = {
    store,
    adapters: { local: adapter } as RunnerDeps['adapters'],
    keyOf: () => '',
    baseUrlOf: () => MANAGED_LOCAL,
    ensureLocal: async () => {
      leases += 1;
      return { url: 'http://127.0.0.1:9', token: 't', done: () => undefined };
    },
  };
  return { deps, leases: () => leases };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const WAITING = 'Waiting for a clip or picture on this Mac to finish. It starts by itself.';
/** The picture has got as far as the lock. Waited for itself: a fixed pause was too short on a busy machine, and a test that failed there kept the lock from the next ones. */
const untilWaiting = (store: JobStore, id: string) => vi.waitFor(async () => expect((await store.load(id))?.progress).toBe(WAITING), { timeout: 15_000, interval: 10 });

describe('a picture on this Mac and a clip share one heavy lock', () => {
  it('waits while a clip holds the lock, says so in plain words, then makes the picture', async () => {
    const store = new JobStore(root);
    const { deps, leases } = localDeps(store);
    const clipDone = gate();
    const clip = withHeavyLock(() => clipDone.promise);
    const job = await createJob(deps, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'tic');
    const running = runJob(deps, job.id);
    await untilWaiting(store, job.id);
    expect(leases()).toBe(0);
    clipDone.open();
    await clip;
    expect((await running).status).toBe('done');
    expect(leases()).toBe(1);
  });

  it('a picture waiting for the lock can be cancelled, and then makes nothing', async () => {
    const store = new JobStore(root);
    const { deps, leases } = localDeps(store);
    const clipDone = gate();
    const clip = withHeavyLock(() => clipDone.promise);
    const job = await createJob(deps, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'tic');
    const running = runJob(deps, job.id);
    await untilWaiting(store, job.id);
    const cancelled = await cancelJob(deps, job.id);
    expect(cancelled.status).toBe('cancelled');
    expect((await running).status).toBe('cancelled');
    clipDone.open();
    await clip;
    expect(leases()).toBe(0);
  });

  it('two pictures that wait do not keep a film that holds the lock from making its own', async () => {
    const store = new JobStore(root);
    const { deps } = localDeps(store);
    const make = () => createJob(deps, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'tic');
    const [first, second, still] = [await make(), await make(), await make()];
    const waitingReady = gate();
    const film = withHeavyLock(async () => {
      await waitingReady.promise;
      return runJob(deps, still.id);
    });
    const waiting = [runJob(deps, first.id), runJob(deps, second.id)];
    await Promise.all([untilWaiting(store, first.id), untilWaiting(store, second.id)]);
    waitingReady.open();
    const late = sleep(15_000).then(() => 'stuck' as const);
    expect(await Promise.race([film.then((job) => job?.status), late])).toBe('done');
    expect((await Promise.all(waiting)).map((job) => job.status)).toEqual(['done', 'done']);
  });

  it('a picture that fails gives the lock back, so the next clip still runs', async () => {
    const store = new JobStore(root);
    const { deps } = localDeps(store, async () => {
      throw new Error('the picture program broke');
    });
    const job = await createJob(deps, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'tic');
    expect((await runJob(deps, job.id)).status).toBe('failed');
    expect(await withHeavyLock(async () => 'next clip', undefined)).toBe('next clip');
  });
});
