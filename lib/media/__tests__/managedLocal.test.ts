// @vitest-environment node
/** A picture on this Mac's own runner: the job asks the supervisor for its address, and says plainly when the program will not start. */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODELS } from '../catalog';
import { MANAGED_LOCAL } from '../localSetup';
import { createJob, runJob, type RunnerDeps } from '../runner';
import { JobStore } from '../store';
import type { ImageRequest, ProviderCall } from '../types';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'managed-local-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
});

async function localJob(deps: RunnerDeps) {
  const model = MODELS.find((m) => m.id === 'local/z-image-turbo')!;
  const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
  return createJob(deps, req, { model, tier: 'local', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'on this Mac' } }, 'tic');
}

describe('a picture from the runner on this Mac', () => {
  it('asks the supervisor for its address, and uses that address for the picture', async () => {
    const store = new JobStore();
    const seen: string[] = [];
    const tokens: string[] = [];
    let asks = 0;
    const deps: RunnerDeps = {
      store,
      keyOf: () => '',
      baseUrlOf: () => MANAGED_LOCAL,
      ensureLocal: async () => { asks += 1; return { url: 'http://127.0.0.1:5555', token: 'run-token', done: () => undefined }; },
      adapters: { local: { provider: 'local', async generate(_m: unknown, _r: unknown, call: ProviderCall) { seen.push(call.baseUrl); tokens.push(call.apiKey); return [PNG]; } } } as unknown as RunnerDeps['adapters'],
    };
    const job = await localJob(deps);
    const done = await runJob(deps, job.id);
    expect(done.status).toBe('done');
    expect(seen).toEqual(['http://127.0.0.1:5555']);
    expect(tokens).toEqual(['run-token']);
    expect(asks).toBe(1);
  });

  it('says in plain words when the program will not start, and makes no picture', async () => {
    const store = new JobStore();
    const deps: RunnerDeps = {
      store,
      keyOf: () => '',
      baseUrlOf: () => MANAGED_LOCAL,
      ensureLocal: async () => { throw new Error('The picture program did not start. Try again.'); },
      adapters: {} as RunnerDeps['adapters'],
    };
    const job = await localJob(deps);
    const done = await runJob(deps, job.id);
    expect(done.status).toBe('failed');
    expect(done.error ?? done.progress ?? '').toContain('did not start');
  });
});
