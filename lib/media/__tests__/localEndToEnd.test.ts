// @vitest-environment node
/**
 * One picture on this Mac, end to end, with fakes only: the real supervisor starts the real runner script (with a fake mflux on the
 * Python path), the local adapter asks it for a picture, and Stop ends the process. No model is loaded and nothing is downloaded.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultRunnerDeps, LocalRunner, runnerScriptPath } from '../localRunner';
import { localAdapter } from '../adapters/local';
import { MODELS } from '../catalog';
import type { ImageRequest, ProviderCall } from '../types';

const FAKE = new URL('./fakeMflux', import.meta.url).pathname;
const saved = process.env.PYTHONPATH;
process.env.PYTHONPATH = FAKE;
const MODEL = mkdtempSync(path.join(os.tmpdir(), 'e2e-model-'));
const real = defaultRunnerDeps('python3', runnerScriptPath(), () => MODEL);
// The fake mflux is put on the Python path for the child only; the allow-listed environment is otherwise the real one.
const runner = new LocalRunner({ ...real, spawn: (command, args, extra) => real.spawn(command, args, { ...extra, PYTHONPATH: FAKE }) });

afterEach(async () => {
  await runner.stop();
});
afterAll(() => {
  if (saved === undefined) delete process.env.PYTHONPATH;
  else process.env.PYTHONPATH = saved;
});

describe('a picture on this Mac, end to end (fakes only)', () => {
  it('starts the program, makes one PNG, and Stop ends the program', async () => {
    const lease = await runner.acquire();
    const url = lease.url;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const model = MODELS.find((m) => m.id === 'local/z-image-turbo')!;
    const req: ImageRequest = { prompt: 'a red fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id, size: '512x512' } as ImageRequest;
    const call: ProviderCall = { apiKey: lease.token, baseUrl: url, signal: new AbortController().signal, fetch };
    const [picture] = await localAdapter.generate(model, req, call);
    lease.done();
    expect(Buffer.from(picture!).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(runner.status().state).toBe('running');
    await runner.stop();
    expect(runner.status().state).toBe('stopped');
    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });
});
