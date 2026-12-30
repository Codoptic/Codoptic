import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CONCURRENT_JOBS, createJob, runJob, type RunnerDeps } from '../runner';
import { Slots } from '../slots';
import { JobStore } from '../store';
import { MODELS } from '../catalog';
import type { ProviderAdapter } from '../types';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'media-slots-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('job slots', () => {
  it('never runs more than the limit, even when jobs start and finish interleaved', async () => {
    expect(MAX_CONCURRENT_JOBS).toBe(2);
    const store = new JobStore(root);
    let active = 0;
    let peak = 0;
    const adapter: ProviderAdapter = {
      provider: 'freerouter',
      async generate() {
        active++;
        peak = Math.max(peak, active);
        // Vary the hold time so one job finishes while another is still starting.
        await new Promise((r) => setTimeout(r, 2 + Math.floor(Math.random() * 15)));
        active--;
        return [PNG];
      },
    };
    const d: RunnerDeps = { store, adapters: { freerouter: adapter } as RunnerDeps['adapters'], keyOf: () => '', baseUrlOf: () => '' };
    const model = MODELS.find((m) => m.id === 'cloudflare/flux-1-schnell')!;
    const route = { model, tier: 'free' as const, needsApproval: false, estimate: { count: 1, currency: 'USD' as const, totalUsd: 0, basis: 'free' } };
    const jobs = [];
    for (let i = 0; i < 6; i++) {
      jobs.push(await createJob(d, { prompt: `picture ${i}`, op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'code'));
    }
    // Start them in a staggered way, so starts land in the middle of other jobs' releases.
    const runs = [];
    for (const job of jobs) {
      runs.push(runJob(d, job.id));
      await new Promise((r) => setTimeout(r, 1));
    }
    const done = await Promise.all(runs);
    expect(peak).toBeLessThanOrEqual(2);
    expect(done.every((j) => j.status === 'done')).toBe(true);
  });
});

describe('Slots: hand-over is direct', () => {
  it('gives a released slot to the waiter, so a new caller cannot take it first', async () => {
    const slots = new Slots(2);
    await slots.take();
    await slots.take();
    let waiterIn = false;
    const waiter = slots.take().then(() => {
      waiterIn = true;
    });
    slots.give();
    // A caller that arrives right after the release must not get the slot the waiter was handed.
    expect(slots.tryTake()).toBe(false);
    await waiter;
    expect(waiterIn).toBe(true);
    expect(slots.inUse()).toBe(2);
  });
});
