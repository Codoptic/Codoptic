import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeTestPicture, runTestPicture } from '../testPicture';
import { JobStore } from '../store';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'media-test-btn-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('Settings test button', () => {
  it('says it will make one picture and what it costs, before it runs', () => {
    const plan = describeTestPicture({ key: () => '', localEndpoint: 'http://127.0.0.1:8190' });
    expect(plan.ready).toBe(true);
    expect(plan.message).toContain('one picture');
    expect(plan.message).toContain('costs nothing');
  });

  it('asks for approval before it runs a paid model, and says the cost is unknown', async () => {
    const fetchMock = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }));
    const d = {
      store: new JobStore(root),
      fetch: fetchMock as unknown as typeof fetch,
      keyOf: () => 'k',
      baseUrlOf: () => '',
      availability: { key: (p: string) => (p === 'openai' ? 'k' : ''), localEndpoint: '' },
    };
    const asked = await runTestPicture(d);
    expect(asked.ok).toBe(false);
    if (!asked.ok) expect(asked.message).toContain('cost is unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a free test picture with no approval', async () => {
    // FreeRouter's client reads its own base URL and key from the environment and the global fetch; all are faked here.
    const saved = { url: process.env.FREE_ROUTER_BASE_URL, key: process.env.FREE_ROUTER_API_KEY };
    process.env.FREE_ROUTER_BASE_URL = 'https://freerouter.test/v1';
    process.env.FREE_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const d = {
        store: new JobStore(root),
        keyOf: () => 'k',
        baseUrlOf: () => '',
        availability: { key: (p: string) => (p === 'freerouter' ? 'k' : ''), localEndpoint: '' },
      };
      const result = await runTestPicture(d);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.job.status).toBe('done');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (saved.url === undefined) delete process.env.FREE_ROUTER_BASE_URL;
      else process.env.FREE_ROUTER_BASE_URL = saved.url;
      if (saved.key === undefined) delete process.env.FREE_ROUTER_API_KEY;
      else process.env.FREE_ROUTER_API_KEY = saved.key;
    }
  });
});
