import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ADAPTERS } from './adapters';
import { MODELS } from './catalog';
import { EXTENSION, MAX_OUTPUT_BYTES, outputFormatOf } from './sniff';
import { JobStore, type JobRecord, type JobOwner } from './store';
import type { Estimate, ImageRequest, MediaProvider, ModelInfo, ProviderAdapter, ProviderCall, Tier } from './types';
import { BadProviderReply, ProviderRefusal } from './types';

/** Two picture jobs at once. A third waits for a slot. */
export const MAX_CONCURRENT_JOBS = 2;

export interface RunnerDeps {
  store: JobStore;
  adapters?: Record<MediaProvider, ProviderAdapter>;
  fetch?: typeof fetch;
  keyOf(provider: MediaProvider): string;
  baseUrlOf(provider: MediaProvider): string;
}

const controllers = new Map<string, AbortController>();
let inFlight = 0;
const waiting: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (inFlight < MAX_CONCURRENT_JOBS) {
    inFlight++;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight++;
}

function release(): void {
  inFlight--;
  waiting.shift()?.();
}

const now = (): string => new Date().toISOString();

/** A new job from a checked request and its route. Paid jobs wait for approval; free and local jobs go straight on. */
export async function createJob(
  deps: RunnerDeps,
  req: ImageRequest,
  route: { model: ModelInfo; tier: Tier; estimate: Estimate; needsApproval: boolean },
  owner: JobOwner,
): Promise<JobRecord> {
  const stamp = now();
  const job: JobRecord = {
    id: `img_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    owner,
    op: req.op,
    model: route.model.id,
    provider: route.model.provider,
    tier: route.tier,
    count: req.count,
    prompt: req.prompt.slice(0, 1000),
    ...(req.size ? { size: req.size } : {}),
    format: req.format,
    estimate: route.estimate,
    status: route.needsApproval ? 'needs_approval' : 'queued',
    progress: route.needsApproval ? 'Waiting for your approval of the cost.' : 'Waiting to start.',
    outputs: [],
    createdAt: stamp,
    updatedAt: stamp,
  };
  await deps.store.save(job);
  pending.set(job.id, req);
  return job;
}

/** Keeps the request's picture bytes in memory only for the life of the job; they are never written to the state folder. */
const pending = new Map<string, ImageRequest>();

/** The person approves a paid job once, with its cap. A null cap approves a job whose price is unknown. */
export async function approveJob(deps: RunnerDeps, id: string, maxUsd: number | null): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (job.status !== 'needs_approval') throw new Error(`Job ${id} is not waiting for approval.`);
  const next = { ...job, approval: { maxUsd }, status: 'queued' as const, progress: 'Approved. Starting.', updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/** Stops a job. A paid call already sent may still be billed, and the card says so. */
export async function cancelJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (['done', 'failed', 'refused', 'cancelled', 'interrupted'].includes(job.status)) return job;
  controllers.get(id)?.abort();
  const note = job.sentAt && job.tier === 'paid' ? ' The provider may still bill for the picture already requested.' : '';
  const next = { ...job, status: 'cancelled' as const, progress: 'Cancelled.', error: `Cancelled.${note}`.trim(), updatedAt: now() };
  await deps.store.save(next);
  pending.delete(id);
  return next;
}

/**
 * Runs a job to its end. A paid job is only sent when its estimate fits what was approved. Whatever comes back is checked:
 * a picture is kept only when its bytes really are a PNG, JPEG or WebP and within the size limit.
 */
export async function runJob(deps: RunnerDeps, id: string): Promise<JobRecord> {
  const job = await requireJob(deps, id);
  if (job.status !== 'queued') return job;
  const req = pending.get(id);
  if (!req) return failJob(deps, job, 'The picture request was lost when Codoptic stopped. Start the job again.', 'interrupted');
  const controller = new AbortController();
  controllers.set(id, controller);
  await acquire();
  try {
    if (controller.signal.aborted) return requireJob(deps, id);
    const current = await requireJob(deps, id);
    if (current.status !== 'queued') return current;
    if (current.tier === 'paid' && !withinApproval(current)) {
      const asking = { ...current, status: 'needs_approval' as const, progress: 'The cost is more than you approved. Ask again.', updatedAt: now() };
      await deps.store.save(asking);
      return asking;
    }
    return await execute(deps, current, req, controller.signal);
  } finally {
    release();
    controllers.delete(id);
    pending.delete(id);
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
  const call: ProviderCall = { apiKey: deps.keyOf(job.provider), baseUrl: deps.baseUrlOf(job.provider), signal, fetch: deps.fetch ?? fetch };
  const model = MODELS.find((m) => m.id === job.model);
  if (!model) return failJob(deps, job, `There is no picture model called ${job.model}.`, 'failed');
  let running: JobRecord = { ...job, status: 'running', progress: 'Waiting for the picture.', sentAt: now(), updatedAt: now() };
  await deps.store.save(running);
  try {
    const pictures = await adapter.generate(model, req, call);
    if (signal.aborted) return cancelledRecord(deps, running);
    const dir = deps.store.dir(job.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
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
  const next = { ...job, status: 'cancelled' as const, progress: 'Cancelled.', error: `Cancelled.${note}`, updatedAt: now() };
  await deps.store.save(next);
  return next;
}

async function failJob(deps: RunnerDeps, job: JobRecord, error: string, status: 'failed' | 'refused' | 'interrupted'): Promise<JobRecord> {
  const next = { ...job, status, progress: status === 'refused' ? 'Refused by the provider.' : 'Failed.', error, updatedAt: now() };
  await deps.store.save(next);
  return next;
}

/**
 * On start: a job still running or queued is marked interrupted. It is never sent again, so a paid job is not paid for
 * twice. A paid job that had been sent says the provider may have billed it.
 */
export async function recoverJobs(store: JobStore): Promise<JobRecord[]> {
  const jobs = await store.list();
  const out: JobRecord[] = [];
  for (const job of jobs) {
    if (job.status !== 'running' && job.status !== 'queued') continue;
    const note = job.sentAt && job.tier === 'paid' ? ' The provider may have billed it: check the provider\'s usage page.' : '';
    const next = { ...job, status: 'interrupted' as const, progress: 'Stopped.', error: `Codoptic stopped during this job, so it was not sent again.${note}`, updatedAt: now() };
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
