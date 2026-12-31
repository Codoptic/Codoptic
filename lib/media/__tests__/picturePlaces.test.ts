// @vitest-environment node
/** The picture line: stages while a picture is made, Stop that really ends a local picture, and a view with no file paths. */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODELS } from '../catalog';
import { jobView } from '../jobView';
import { cancelJob, createJob, requireJob, runJob, type RunnerDeps } from '../runner';
import { JobStore } from '../store';
import type { ImageRequest, ProviderCall } from '../types';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'picture-line-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
});

const model = MODELS.find((m) => m.id === 'local/z-image-turbo')!;
const req: ImageRequest = { prompt: 'a fox in the snow', op: 'generate', count: 1, references: [], format: 'png', model: model.id };

/** A local picture that is being made until it is stopped, as the real program would be. */
function slowLocal(store: JobStore, stopLocal: () => Promise<void>, seen: string[]): RunnerDeps {
  return {
    store,
    keyOf: () => '',
    baseUrlOf: () => 'managed-on-this-mac',
    ensureLocal: async () => ({ url: 'http://127.0.0.1:5555', token: 'tok', done: () => undefined }),
    stopLocal,
    adapters: {
      local: {
        provider: 'local',
        generate: (_m: unknown, _r: unknown, call: ProviderCall) =>
          new Promise<Uint8Array[]>((_resolve, reject) => {
            seen.push('making');
            // Stop can come between the saved stage and this call; a real request refuses a signal that is already stopped.
            if (call.signal!.aborted) return reject(new Error('stopped'));
            call.signal!.addEventListener('abort', () => reject(new Error('stopped')));
          }),
      },
    } as unknown as RunnerDeps['adapters'],
  };
}

describe('the picture line', () => {
  it('says what is happening: starting the program, then making the picture', async () => {
    const store = new JobStore();
    const stages: string[] = [];
    const deps: RunnerDeps = {
      store,
      keyOf: () => '',
      baseUrlOf: () => 'managed-on-this-mac',
      ensureLocal: async () => {
        stages.push((await requireJob(deps, job.id)).progress);
        return { url: 'http://127.0.0.1:5555', token: 'tok', done: () => undefined };
      },
      adapters: {
        local: {
          provider: 'local',
          generate: async () => {
            stages.push((await requireJob(deps, job.id)).progress);
            return [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])];
          },
        },
      } as unknown as RunnerDeps['adapters'],
    };
    const job = await createJob(deps, req, { model, tier: 'local', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'on this Mac' } }, 'code');
    await runJob(deps, job.id);
    expect(stages).toEqual(['Starting the picture program.', 'Making the picture.']);
    expect((await requireJob(deps, job.id)).progress).toBe('Done.');
  });

  it('Stop really ends a local picture: the program is stopped, the job says so, and nothing is saved', async () => {
    const store = new JobStore();
    const stopLocal = vi.fn(async () => undefined);
    const deps = slowLocal(store, stopLocal, []);
    const job = await createJob(deps, req, { model, tier: 'local', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'on this Mac' } }, 'code');
    const running = runJob(deps, job.id);
    while ((await requireJob(deps, job.id)).progress !== 'Making the picture.') await new Promise((r) => setTimeout(r, 5));
    await cancelJob(deps, job.id);
    const ended = await running;
    expect(stopLocal).toHaveBeenCalledTimes(1);
    expect(ended.status).toBe('cancelled');
    expect(ended.outputs).toEqual([]);
    expect(readdirSync(store.dir(job.id)).filter((name) => name.startsWith('picture-'))).toEqual([]);
  });

  it('the view shows the words, the stage and the seconds, and never a file path', async () => {
    const store = new JobStore();
    const deps = slowLocal(store, async () => undefined, []);
    const job = await createJob(deps, req, { model, tier: 'local', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'on this Mac' } }, 'tic');
    const view = jobView({ ...job, createdAt: new Date(Date.now() - 42_000).toISOString(), outputs: [{ file: '/private/secret/picture-1.png', format: 'png', bytes: 10 }] }, Date.now());
    expect(view.seconds).toBe(42);
    expect(view.prompt).toBe('a fox in the snow');
    expect(view.canStop).toBe(true);
    expect(JSON.stringify(view)).not.toContain('/private/secret');
    expect(view.outputs).toEqual([{ index: 1, format: 'png' }]);
  });
});
