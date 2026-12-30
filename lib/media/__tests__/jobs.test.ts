import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chooseRoute, MODELS, type Availability } from '../catalog';
import { screenPrompt, providerRefusalText } from '../safety';
import { EXTENSION, outputFormatOf, sniffImage } from '../sniff';
import { planImage, startIfFree } from '../service';
import { approveJob, cancelJob, createJob, recoverJobs, runJob, type RunnerDeps } from '../runner';
import { JobStore, type JobRecord } from '../store';
import { type ImageRequest, type MediaProvider, type ProviderAdapter, type ProviderCall } from '../types';
import { checkLocalEndpoint, readMediaSettings, saveMediaSettings } from '../settings';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const WEBP = Buffer.from('52494646100000005745425056503820', 'hex');

let root: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = { CODOPTIC_STATE_DIR: process.env.CODOPTIC_STATE_DIR, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  root = await mkdtemp(path.join(os.tmpdir(), 'media-test-'));
  process.env.CODOPTIC_STATE_DIR = root;
  delete process.env.OPENAI_API_KEY;
});

afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await rm(root, { recursive: true, force: true });
});

const noKeys: Availability = { key: () => '', localEndpoint: '' };
const freeKeys: Availability = { key: (p) => (p === 'freerouter' ? 'fr-key' : ''), localEndpoint: '' };

/** A deferred provider call: it waits until the test releases it, or until the job is cancelled. */
function heldAdapter(provider: MediaProvider, reply: () => Uint8Array[] | Promise<Uint8Array[]> = () => [PNG]) {
  const calls: ProviderCall[] = [];
  let release: () => void = () => {};
  const adapter: ProviderAdapter = {
    provider,
    generate(_model, _req, call) {
      calls.push(call);
      return new Promise<Uint8Array[]>((resolve, reject) => {
        release = () => resolve(reply());
        call.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    },
  };
  return { adapter, calls, release: () => release() };
}

function deps(store: JobStore, adapters: Partial<Record<MediaProvider, ProviderAdapter>>, fetchFn?: typeof fetch): RunnerDeps {
  return {
    store,
    fetch: fetchFn,
    adapters: { local: adapters.local, freerouter: adapters.freerouter, openai: adapters.openai, gemini: adapters.gemini, openrouter: adapters.openrouter } as RunnerDeps['adapters'],
    keyOf: () => 'key',
    baseUrlOf: () => 'http://127.0.0.1:8190',
  };
}

const freeAdapter = (reply: Uint8Array[] = [PNG]): ProviderAdapter => ({ provider: 'freerouter', async generate() { return reply; } });

describe('sniffing and the prompt screen', () => {
  it('reads the picture type from the bytes, never from a name', () => {
    expect(sniffImage(PNG)).toBe('png');
    expect(sniffImage(JPEG)).toBe('jpg');
    expect(sniffImage(WEBP)).toBe('webp');
    expect(sniffImage(Buffer.from('<html>not a picture</html>'))).toBeNull();
    expect(outputFormatOf(Buffer.from('jpegbytes'))).toBeNull();
    expect(EXTENSION[outputFormatOf(PNG)!]).toBe('png');
  });

  it('refuses sexual pictures of minors, sexual pictures of named people, and realistic pictures of named people', () => {
    expect(screenPrompt('a sexy 15 year old girl').ok).toBe(false);
    expect(screenPrompt('nude picture of Jane Smith').ok).toBe(false);
    expect(screenPrompt('realistic photo of Tom Hardy at a bar').ok).toBe(false);
    expect(screenPrompt('a cartoon fox in a forest').ok).toBe(true);
    expect(screenPrompt('a photo of a red bicycle').ok).toBe(true);
  });

  it('passes a provider refusal on in plain words, shortened', () => {
    expect(providerRefusalText('Blocked   by\nsafety  system')).toBe('The provider refused this picture: Blocked by safety system.');
  });
});

describe('routes and approval', () => {
  it('prefers local, then free, then paid, and names what cannot be used', () => {
    const local: Availability = { key: (p) => (p === 'freerouter' ? 'k' : p === 'openai' ? 'k' : ''), localEndpoint: 'http://127.0.0.1:8190' };
    expect(chooseRoute({ op: 'generate', references: [], count: 1 }, local)).toMatchObject({ tier: 'local', needsApproval: false });
    expect(chooseRoute({ op: 'generate', references: [], count: 1 }, freeKeys)).toMatchObject({ tier: 'free', needsApproval: false });
    const paidOnly: Availability = { key: (p) => (p === 'openai' ? 'k' : ''), localEndpoint: '' };
    expect(chooseRoute({ op: 'generate', references: [], count: 1 }, paidOnly)).toMatchObject({ tier: 'paid', needsApproval: true });
    expect(chooseRoute({ op: 'generate', references: [], count: 1 }, noKeys)).toEqual({ error: 'No picture model is usable. Check the picture models in Settings.' });
  });

  it('says the price is unknown when a paid model has no confirmed price', () => {
    const route = chooseRoute({ op: 'generate', references: [], count: 2, model: 'openai/gpt-image-2.6-flare' }, { key: () => 'k', localEndpoint: '' });
    expect(route).toMatchObject({ estimate: { totalUsd: null, count: 2 } });
    expect('estimate' in route ? route.estimate.basis : '').toContain('not confirmed');
  });

  it('does not run a paid job whose estimate is above what was approved, and asks again', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!;
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
    const job = await createJob(deps(store, {}), req, { model, tier: 'paid', needsApproval: true, estimate: { count: 1, currency: 'USD', totalUsd: 0.5, basis: 'test' } }, 'code');
    await approveJob(deps(store, {}), job.id, 0.1);
    // Force the stored estimate above the cap, as a changed price would.
    await store.save({ ...(await store.load(job.id))!, estimate: { count: 1, currency: 'USD', totalUsd: 0.5, basis: 'test' }, approval: { maxUsd: 0.1 } } as JobRecord);
    let called = false;
    const never: ProviderAdapter = { provider: 'openai', async generate() { called = true; return [PNG]; } };
    const result = await runJob(deps(store, { openai: never }), job.id);
    expect(called).toBe(false);
    expect(result.status).toBe('needs_approval');
  });
});

describe('restart in the middle of a paid job', () => {
  it('marks the job interrupted and never sends the paid call again', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!;
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
    const held = heldAdapter('openai');
    const d = deps(store, { openai: held.adapter });
    const job = await createJob(d, req, { model, tier: 'paid', needsApproval: true, estimate: { count: 1, currency: 'USD', totalUsd: null, basis: 'unknown' } }, 'code');
    await approveJob(d, job.id, null);
    const running = runJob(d, job.id);
    // Wait until the paid call has been sent and recorded.
    for (let i = 0; i < 100 && held.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect((await store.load(job.id))?.sentAt).toBeTruthy();

    // Simulate a restart: a new store reads the disk and marks the job.
    const after = await recoverJobs(new JobStore(root));
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ status: 'interrupted' });
    expect(after[0]!.error).toContain('not sent again');
    expect(after[0]!.error).toContain('may have billed');

    // Asking to run it again does not send a second paid call.
    const again = await runJob(d, job.id);
    expect(again.status).toBe('interrupted');
    expect(held.calls).toHaveLength(1);

    held.release();
    await running.catch(() => undefined);
  });
});

describe('provider replies that are not pictures', () => {
  it('fails a provider HTML page that arrives with status 200, and writes no file', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!;
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
    const html = (async () => new Response('<!doctype html><html>Service unavailable</html>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
    const d = deps(store, {}, html);
    const job = await createJob(d, req, { model, tier: 'paid', needsApproval: true, estimate: { count: 1, currency: 'USD', totalUsd: null, basis: 'unknown' } }, 'code');
    await approveJob(d, job.id, null);
    const done = await runJob(d, job.id);
    expect(done.status).toBe('failed');
    expect(done.error).toBe('The provider sent a web page instead of a picture.');
    expect(done.outputs).toEqual([]);
  });

  it('refuses bytes that do not match a picture type, and writes no file', async () => {
    const store = new JobStore(root);
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: 'cloudflare/flux-1-schnell' };
    const model = MODELS.find((m) => m.id === 'cloudflare/flux-1-schnell')!;
    const d = deps(store, { freerouter: freeAdapter([Buffer.from('plain text, not a picture')]) });
    const job = await createJob(d, req, { model, tier: 'free', needsApproval: false, estimate: { count: 1, currency: 'USD', totalUsd: 0, basis: 'free' } }, 'code');
    const done = await runJob(d, job.id);
    expect(done.status).toBe('failed');
    expect(done.error).toContain('not a PNG, JPEG or WebP');
    expect((await readdir(path.join(root, 'jobs', job.id))).filter((f) => f.startsWith('picture-'))).toEqual([]);
  });

  it('passes on a provider refusal in plain words', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!;
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
    const refusal = (async () => new Response(JSON.stringify({ error: { message: 'Your request was rejected by the safety system.' } }), { status: 400, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const d = deps(store, {}, refusal);
    const job = await createJob(d, req, { model, tier: 'paid', needsApproval: true, estimate: { count: 1, currency: 'USD', totalUsd: null, basis: 'unknown' } }, 'code');
    await approveJob(d, job.id, null);
    const done = await runJob(d, job.id);
    expect(done.status).toBe('refused');
    expect(done.error).toBe('The provider refused this picture: Your request was rejected by the safety system.');
  });
});

describe('cancel', () => {
  it('stops a running job, says a paid picture may still be billed, and saves nothing', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare')!;
    const req: ImageRequest = { prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', model: model.id };
    const held = heldAdapter('openai');
    const d = deps(store, { openai: held.adapter });
    const job = await createJob(d, req, { model, tier: 'paid', needsApproval: true, estimate: { count: 1, currency: 'USD', totalUsd: null, basis: 'unknown' } }, 'code');
    await approveJob(d, job.id, null);
    const running = runJob(d, job.id);
    for (let i = 0; i < 100 && held.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const cancelled = await cancelJob(d, job.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.error).toContain('may still bill');
    expect(held.calls[0]!.signal?.aborted).toBe(true);
    const settled = await running;
    expect(settled.status).toBe('cancelled');
    expect(await store.load(job.id)).toMatchObject({ status: 'cancelled' });
    expect((await readdir(path.join(root, 'jobs', job.id))).filter((f) => f.startsWith('picture-'))).toEqual([]);
  });
});

describe('two jobs at once', () => {
  it('runs both, keeps their pictures apart, and keeps their records separate', async () => {
    const store = new JobStore(root);
    const model = MODELS.find((m) => m.id === 'cloudflare/flux-1-schnell')!;
    let active = 0;
    let peak = 0;
    const slow: ProviderAdapter = {
      provider: 'freerouter',
      async generate(_m, req) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return [req.prompt === 'first' ? PNG : JPEG];
      },
    };
    const d = deps(store, { freerouter: slow });
    const route = { model, tier: 'free' as const, needsApproval: false, estimate: { count: 1, currency: 'USD' as const, totalUsd: 0, basis: 'free' } };
    const a = await createJob(d, { prompt: 'first', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'code');
    const b = await createJob(d, { prompt: 'second', op: 'generate', count: 1, references: [], format: 'png', model: model.id }, route, 'tic');
    const [ra, rb] = await Promise.all([runJob(d, a.id), runJob(d, b.id)]);
    expect(ra.status).toBe('done');
    expect(rb.status).toBe('done');
    expect(ra.outputs[0]!.file).not.toBe(rb.outputs[0]!.file);
    expect(ra.outputs[0]!.format).toBe('png');
    expect(rb.outputs[0]!.format).toBe('jpg');
    expect(await readFile(ra.outputs[0]!.file)).toEqual(PNG);
    expect(await readFile(rb.outputs[0]!.file)).toEqual(JPEG);
    expect(peak).toBeLessThanOrEqual(2);
    expect((await store.load(a.id))?.owner).toBe('code');
    expect((await store.load(b.id))?.owner).toBe('tic');
  });
});

describe('planning', () => {
  it('refuses a request before any provider is called, and returns the reason', async () => {
    const store = new JobStore(root);
    const planned = await planImage({ prompt: 'a nude photo of Jane Smith' }, 'code', { ...deps(store, {}), availability: freeKeys });
    expect(planned).toEqual({ ok: false, error: 'Codoptic will not make sexual pictures of a real, named person.' });
  });

  it('starts a free job without approval, and holds a paid job for approval', async () => {
    const store = new JobStore(root);
    const d = { ...deps(store, { freerouter: freeAdapter() }), availability: freeKeys };
    const free = await planImage({ prompt: 'a fox' }, 'code', d);
    expect(free.ok).toBe(true);
    if (free.ok) expect((await startIfFree(free.planned, d)).status).toBe('done');
    const paid = await planImage({ prompt: 'a fox', model: 'openai/gpt-image-2.6-flare' }, 'tic', { ...d, availability: { key: () => 'k', localEndpoint: '' } });
    expect(paid.ok).toBe(true);
    if (paid.ok) expect(paid.planned.job.status).toBe('needs_approval');
  });

  it('keeps the settings of the local runner to this Mac only', () => {
    expect(checkLocalEndpoint('http://127.0.0.1:8190')).toEqual({ ok: true, value: 'http://127.0.0.1:8190' });
    expect(checkLocalEndpoint('http://example.com:8190').ok).toBe(false);
    expect(checkLocalEndpoint('https://localhost:8190').ok).toBe(false);
  });

  it('reads and writes the local runner setting', async () => {
    await saveMediaSettings({ localEndpoint: 'http://localhost:8190' }, root);
    expect(await readMediaSettings(root)).toEqual({ localEndpoint: 'http://localhost:8190' });
    await expect(saveMediaSettings({ localEndpoint: 'http://10.0.0.5:8190' }, root)).rejects.toThrow('on this Mac');
  });
});

