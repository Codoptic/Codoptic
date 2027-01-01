import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ADAPTERS } from './adapters';
import { MODELS } from './catalog';
import { Slots } from './slots';
import { EXTENSION, MAX_OUTPUT_BYTES, outputFormatOf, sniffImage } from './sniff';
import { JobStore, mediaRoot, type JobRecord, type JobOwner } from './store';
import { freeBytesAt, lowSpaceWordsFor } from '@/lib/costudio/freeSpace';
import type { Estimate, ImageRequest, MediaProvider, ProviderAdapter, ProviderCall, Tier } from './types';
import { BadProviderReply, ProviderRefusal } from './types';
import { MANAGED_LOCAL } from './localSetup';
import { withHeavyLock } from '@/lib/costudio/clips/heavy';
import type { Lease } from './localRunner';

/** Two picture jobs at once. A third waits for a slot. */
export const MAX_CONCURRENT_JOBS = 2;

/** A picture job writes its pictures and a local model's work files: a few gigabytes are kept spare. */
export const PICTURE_NEEDS_BYTES = 2 * 1024 * 1024 * 1024;

/** The plain words that refuse a picture job for lack of room on the disk, or null when there is room. */
export async function spaceRefusalFor(freeBytes?: (dir: string) => Promise<number | null>): Promise<string | null> {
  return lowSpaceWordsFor(await (freeBytes ?? freeBytesAt)(mediaRoot()), PICTURE_NEEDS_BYTES);
}

export interface RunnerDeps {
  store: JobStore;
  /** The free bytes where pictures are kept. Read from the disk when absent. */
  freeBytes?: (dir: string) => Promise<number | null>;
  adapters?: Record<MediaProvider, ProviderAdapter>;
  fetch?: typeof fetch;
  keyOf(provider: MediaProvider): string;
  baseUrlOf(provider: MediaProvider): string;
  /** Starts this Mac's picture program if needed and holds it until the lease is done. Used when baseUrlOf gives MANAGED_LOCAL. */
  ensureLocal?: () => Promise<Lease>;
  /** Ends this Mac's picture program, so Stop on a local picture really stops the making of it. */
  stopLocal?: () => Promise<void>;
}

const controllers = new Map<string, AbortController>();
const WAITING_FOR_HEAVY = 'Waiting for a clip or picture on this Mac to finish. It starts by itself.';
const slots = new Slots(MAX_CONCURRENT_JOBS);
const now = (): string => new Date().toISOString();

/**
 * A new job from a checked request and its route. The reference and mask pictures are written into the job's own folder
 * at once, so a paid job that waits for approval keeps them through a restart. Paid jobs wait for approval; free and local
 * jobs go straight on.
 */
export async function createJob(
  deps: RunnerDeps,
  req: ImageRequest,
  route: { model: { id: string; provider: MediaProvider }; tier: Tier; estimate: Estimate; needsApproval: boolean },
  owner: JobOwner,
): Promise<JobRecord> {
  const stamp = now();
  const id = `img_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const dir = deps.store.dir(id);
  await mkdir(path.join(dir, 'inputs'), { recursive: true, mode: 0o700 });
  const inputs: string[] = [];
  for (const [index, bytes] of req.references.entries()) {
    const type = sniffImage(bytes);
    if (!type) throw new Error('A reference picture is not a PNG, JPEG, WebP or GIF picture.');
    const name = `inputs/ref-${index + 1}.${type === 'jpg' ? 'jpg' : type}`;
    await writeFile(path.join(dir, name), bytes, { mode: 0o600 });
    inputs.push(name);
  }
  let mask: string | undefined;
  if (req.mask) {
    const type = sniffImage(req.mask);
    if (!type) throw new Error('The mask is not a PNG, JPEG, WebP or GIF picture.');
    mask = `inputs/mask.${type}`;
    await writeFile(path.join(dir, mask), req.mask, { mode: 0o600 });
  }
  const job: JobRecord = {
    id,
    owner,
    op: req.op,
    model: route.model.id,
    provider: route.model.provider,
    tier: route.tier,
    count: req.count,
    prompt: req.prompt.slice(0, 4000),
    ...(req.size ? { size: req.size } : {}),
    ...(req.aspect ? { aspect: req.aspect } : {}),
    ...(req.seed !== undefined ? { seed: req.seed } : {}),
    format: req.format,
    estimate: route.estimate,
    inputs,
    ...(mask ? { mask } : {}),
    status: route.needsApproval ? 'needs_approval' : 'queued',
    progress: route.needsApproval ? 'Waiting for your approval of the cost.' : 'Waiting to start.',
    outputs: [],
    createdAt: stamp,
    updatedAt: stamp,
  };
  await deps.store.save(job);
  return job;
}

/** The request a job was made with, read back from its folder. */
async function loadRequest(store: JobStore, job: JobRecord): Promise<ImageRequest> {
  const dir = store.dir(job.id);
  const references = await Promise.all(job.inputs.map((name) => readFile(path.join(dir, name)).then((b) => new Uint8Array(b))));
  const mask = job.mask ? new Uint8Array(await readFile(path.join(dir, job.mask))) : undefined;
  return { prompt: job.prompt, op: job.op, count: job.count, size: job.size, aspect: job.aspect, seed: job.seed, references, mask, format: job.format, model: job.model };
}

/** The person approves a paid job once, with its cap. A null cap approves a job whose price is unknown. */
export async function approveJob(deps: RunnerDeps, id: string, maxUsd: number | null): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (job.status !== 'needs_approval') throw new Error(`Job ${id} is not waiting for approval.`);
  const next: JobRecord = { ...job, approval: { maxUsd }, status: 'queued', progress: 'Approved. Starting.', updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/** Stops a job. A paid call already sent may still be billed, and the card says so. */
export async function cancelJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (['done', 'failed', 'refused', 'cancelled', 'interrupted'].includes(job.status)) return job;
  controllers.get(id)?.abort();
  if (job.provider === 'local' && deps.stopLocal) await deps.stopLocal();
  const note = job.sentAt && job.tier === 'paid' ? ' The provider may still bill for the picture already requested.' : '';
  const next: JobRecord = { ...job, status: 'cancelled', progress: 'Cancelled.', error: `Cancelled.${note}`.trim(), updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/**
 * A job that was cut off before its picture came back. A free or local job can be tried again: nothing was charged. A paid
 * job cannot, because the provider may already have billed the first attempt.
 */
export async function retryJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  await prepareRetry(deps, id);
  return runJob(deps, id);
}

/** Puts a cut-off free or local job back in the queue, and returns it, without making the picture. */
export async function prepareRetry(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (job.status !== 'interrupted') throw new Error(`Job ${id} was not cut off, so there is nothing to try again.`);
  if (job.tier === 'paid') throw new Error('A paid picture is not sent again automatically: the provider may have billed the first attempt. Make a new picture to pay again.');
  const next: JobRecord = { ...job, status: 'queued', progress: 'Trying again.', error: undefined, sentAt: undefined, updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/**
 * Runs a job to its end. A paid job is only sent when its estimate fits what was approved. Whatever comes back is checked:
 * a picture is kept only when its bytes really are a PNG, JPEG or WebP and within the size limit.
 */
export async function runJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (job.status !== 'queued') return job;
  const controller = new AbortController();
  controllers.set(id, controller);
  await deps.store.save({ ...job, progress: 'Waiting for its turn.', updatedAt: now() });
  const work = async (): Promise<JobRecord> => {
    await slots.take();
    try {
      if (controller.signal.aborted) return await requireJob(deps, id);
      const current = await requireJob(deps, id);
      if (current.status !== 'queued') return current;
      if (current.tier === 'paid' && !withinApproval(current)) {
        const asking: JobRecord = { ...current, status: 'needs_approval', progress: 'The cost is more than you approved. Ask again.', updatedAt: now() };
        await deps.store.save(asking);
        return asking;
      }
      return await execute(deps, current, await loadRequest(deps.store, current), controller.signal);
    } finally {
      slots.give();
    }
  };
  try {
    if (deps.baseUrlOf(job.provider) !== MANAGED_LOCAL) return await work();
    // A picture on this Mac needs most of the memory, so it shares one lock with clips. The lock comes before the slot: two pictures
    // that waited with a slot each would keep a film, which holds the lock, from ever making its own.
    let told: Promise<void> | undefined;
    const made = await withHeavyLock(
      async () => {
        await told;
        return work();
      },
      controller.signal,
      () => void (told = deps.store.save({ ...job, progress: WAITING_FOR_HEAVY, updatedAt: now() }).catch(() => undefined)),
    );
    await told;
    return made ?? (await cancelledRecord(deps, job));
  } finally {
    controllers.delete(id);
  }
}

function withinApproval(job: JobRecord): boolean {
  if (!job.approval) return false;
  const total = job.estimate.totalUsd;
  if (total === null) return true;
  return job.approval.maxUsd !== null && total <= job.approval.maxUsd;
}

async function execute(deps: RunnerDeps, job: JobRecord, req: ImageRequest, signal: AbortSignal): Promise<JobRecord> {
  const adapter = deps.adapters?.[job.provider] ?? ADAPTERS[job.provider];
  const model = MODELS.find((m) => m.id === job.model);
  if (!model) return failJob(deps, job, `There is no picture model called ${job.model}.`, 'failed');
  let baseUrl = deps.baseUrlOf(job.provider);
  let apiKey = deps.keyOf(job.provider);
  let lease: Lease | null = null;
  if (baseUrl === MANAGED_LOCAL) {
    try {
      await deps.store.save({ ...job, progress: 'Starting the picture program.', updatedAt: now() });
      lease = deps.ensureLocal ? await deps.ensureLocal() : null;
    } catch (failure) {
      return failJob(deps, job, failure instanceof Error ? failure.message : 'The picture program could not start.', 'failed');
    }
    if (!lease) return failJob(deps, job, 'The picture program is not set up. Set it up under Pictures in Settings.', 'failed');
    baseUrl = lease.url;
    apiKey = lease.token;
  }
  const call: ProviderCall = { apiKey, baseUrl, signal, fetch: deps.fetch ?? fetch };
  let running: JobRecord = { ...job, status: 'running', progress: 'Making the picture.', sentAt: now(), updatedAt: now() };
  await deps.store.save(running);
  try {
    let pictures: Uint8Array[];
    try {
      await deps.store.save({ ...running, progress: 'Making the picture.', updatedAt: now() });
      pictures = await adapter.generate(model, req, call);
      await deps.store.save({ ...running, progress: 'Checking the picture.', updatedAt: now() });
    } finally {
      lease?.done();
    }
    if (signal.aborted) return cancelledRecord(deps, running);
    const dir = deps.store.dir(job.id);
    const outputs: JobRecord['outputs'] = [];
    for (const [index, bytes] of pictures.slice(0, job.count).entries()) {
      if (bytes.byteLength > MAX_OUTPUT_BYTES) throw new BadProviderReply('The picture is larger than the 20 MB limit.');
      const format = outputFormatOf(bytes);
      if (!format) throw new BadProviderReply('The bytes sent back are not a PNG, JPEG or WebP picture, so they were not saved.');
      const file = path.join(dir, `picture-${index + 1}.${EXTENSION[format]}`);
      await writeFile(file, bytes, { mode: 0o600 });
      outputs.push({ file, format, bytes: bytes.byteLength });
    }
    if (!outputs.length) throw new BadProviderReply('The provider returned no picture.');
    running = { ...running, status: 'done', progress: 'Done.', outputs, updatedAt: now() };
    await deps.store.save(running);
    return running;
  } catch (error) {
    if (signal.aborted) return cancelledRecord(deps, running);
    if (error instanceof ProviderRefusal) return failJob(deps, running, error.message, 'refused');
    if (error instanceof BadProviderReply) return failJob(deps, running, error.message, 'failed');
    const text = error instanceof Error ? error.message : 'The picture job failed.';
    return failJob(deps, running, text, 'failed');
  }
}

async function cancelledRecord(deps: RunnerDeps, job: JobRecord): Promise<JobRecord> {
  const note = job.tier === 'paid' ? ' The provider may still bill for the picture already requested.' : '';
  const next: JobRecord = { ...job, status: 'cancelled', progress: 'Cancelled.', error: `Cancelled.${note}`, updatedAt: now() };
  await deps.store.save(next);
  return next;
}

async function failJob(deps: RunnerDeps, job: JobRecord, error: string, status: 'failed' | 'refused' | 'interrupted'): Promise<JobRecord> {
  const next: JobRecord = { ...job, status, progress: status === 'refused' ? 'Refused by the provider.' : 'Failed.', error, updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/**
 * On start: a job still running or queued is marked interrupted. It is never sent again by itself, so a paid job is not paid
 * for twice. A paid job that had been sent says the provider may have billed it. Jobs waiting for approval keep their pictures.
 */
export async function recoverJobs(store: JobStore): Promise<JobRecord[]> {
  const jobs = await store.list();
  const out: JobRecord[] = [];
  for (const job of jobs) {
    if (job.status !== 'running' && job.status !== 'queued') continue;
    const note = job.sentAt && job.tier === 'paid' ? ' The provider may have billed it: check the provider\'s usage page.' : '';
    const next: JobRecord = { ...job, status: 'interrupted', progress: 'Stopped.', error: `Codoptic stopped during this job, so it was not sent again.${note}`, updatedAt: now() };
    await store.save(next);
    out.push(next);
  }
  return out;
}

export async function requireJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await deps.store.load(id);
  if (!job) throw new Error(`There is no picture job ${id}.`);
  return job;
}
