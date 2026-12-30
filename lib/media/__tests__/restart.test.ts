import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODELS } from '../catalog';
import { approveJob, createJob, recoverJobs, retryJob, runJob, type RunnerDeps } from '../runner';
import { JobStore } from '../store';
import type { ImageRequest, ProviderAdapter } from '../types';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const REF = Buffer.from('89504e470d0a1a0a00000001aaaa', 'hex');
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'media-restart-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function recorder(seen: ImageRequest[]): ProviderAdapter {
  return {
    provider: 'openai',
    async generate(_m, req) {
      seen.push(req);
      return [PNG];
    },
  };
}

const paidRoute = () => ({
  model: MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!,
  tier: 'paid' as const,
  needsApproval: true,
  estimate: { count: 1, currency: 'USD' as const, totalUsd: null, basis: 'unknown' },
});

describe('restart keeps what a job needs', () => {
  it('keeps the reference pictures of a paid job waiting for approval, through a restart', async () => {
    const store = new JobStore(root);
    const d: RunnerDeps = { store, keyOf: () => 'k', baseUrlOf: () => '' };
    const job = await createJob(d, { prompt: 'edit it', op: 'edit', count: 1, references: [new Uint8Array(REF)], format: 'png', model: 'openai/gpt-image-2.6-flare' }, paidRoute(), 'code');
    expect(job.status).toBe('needs_approval');

    // Restart: a new store reads the disk. The job is still waiting, not cut off.
    const after = new JobStore(root);
    expect(await recoverJobs(after)).toEqual([]);
    const seen: ImageRequest[] = [];
    const d2: RunnerDeps = { store: after, keyOf: () => 'k', baseUrlOf: () => '', adapters: { openai: recorder(seen) } as RunnerDeps['adapters'] };
    await approveJob(d2, job.id, null);
    const done = await runJob(d2, job.id);
    expect(done.status).toBe('done');
    expect(seen).toHaveLength(1);
    expect(Buffer.from(seen[0]!.references[0]!)).toEqual(REF);
  });

  it('offers try again for a cut-off free job, which runs once more', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'cloudflare/flux-1-schnell')!;
    const seen: ImageRequest[] = [];
    const freeAdapter: ProviderAdapter = { provider: 'freerouter', async generate(_m, req) { seen.push(req); return [PNG]; } };
    const d: RunnerDeps = { store, keyOf: () => '', baseUrlOf: () => '', adapters: { freerouter: freeAdapter } as RunnerDeps['adapters'] };
    const job = await createJob(d, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, { model, tier: 'free', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'free' } }, 'code');
    await store.save({ ...(await store.load(job.id))!, status: 'interrupted', error: 'Codoptic stopped during this job' });
    const again = await retryJob(d, job.id);
    expect(again.status).toBe('done');
    expect(seen).toHaveLength(1);
  });

  it('does not send a cut-off paid job again', async () => {
    const store = new JobStore(root);
    const d: RunnerDeps = { store, keyOf: () => 'k', baseUrlOf: () => '' };
    const job = await createJob(d, { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: 'openai/gpt-image-2.6-flare' }, paidRoute(), 'code');
    await store.save({ ...(await store.load(job.id))!, status: 'interrupted', error: 'stopped' });
    await expect(retryJob(d, job.id)).rejects.toThrow('may have billed');
  });
});
