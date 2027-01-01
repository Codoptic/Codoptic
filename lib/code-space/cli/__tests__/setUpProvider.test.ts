// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { providerNotSetUpAnswer } from '@/lib/health/providers';
import { askServerProviderSetup, setUpProvider } from '../serverProvider';

// With no model named, a run uses a provider the server is set up with. Before, a server that did not answer fell back to freerouter
// even when only NVIDIA had a key, and the refusal named no provider that would have worked.

describe('the provider a run uses when none is named is one the server has set up', () => {
  it('uses the server default when it is set up, else the first set-up provider, else freerouter', () => {
    expect(setUpProvider('nvidia', ['nvidia'])).toBe('nvidia');
    expect(setUpProvider('freerouter', ['nvidia'])).toBe('nvidia');
    expect(setUpProvider(null, ['nvidia'])).toBe('nvidia');
    expect(setUpProvider('nvidia', [])).toBe('nvidia');
    expect(setUpProvider(null, [])).toBe('freerouter');
  });

  it('reads the set-up providers and the default from the providers route, and gives nothing when the route refuses', async () => {
    const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await askServerProviderSetup('http://127.0.0.1:3000', {}, answer({ providers: [{ id: 'nvidia', label: 'NVIDIA NIM' }], defaultProvider: 'freerouter' }))).toEqual({ defaultProvider: 'freerouter', configured: ['nvidia'] });
    expect(await askServerProviderSetup('http://127.0.0.1:3000', {}, answer({ providers: [{ id: 'nvidia' }] }, 401))).toBeNull();
    expect(await askServerProviderSetup('http://127.0.0.1:3000', {}, (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe('the refusal for a provider with no key names a provider that is set up', () => {
  // Keys are read from this process's environment, as the server reads them.
  const saved = { nvidia: process.env.NVIDIA_NIM_API_KEY, freerouter: process.env.FREE_ROUTER_API_KEY };
  beforeEach(() => {
    delete process.env.NVIDIA_NIM_API_KEY;
    delete process.env.FREE_ROUTER_API_KEY;
  });
  afterEach(() => {
    if (saved.nvidia === undefined) delete process.env.NVIDIA_NIM_API_KEY; else process.env.NVIDIA_NIM_API_KEY = saved.nvidia;
    if (saved.freerouter === undefined) delete process.env.FREE_ROUTER_API_KEY; else process.env.FREE_ROUTER_API_KEY = saved.freerouter;
  });

  it('keeps the plain wording when nothing else is set up', () => {
    expect(providerNotSetUpAnswer('freerouter', 'Code mode cannot run autonomously')).toBe(
      'The "freerouter" provider is not configured (no API key found), so Code mode cannot run autonomously. Add a provider key and retry.',
    );
  });

  it('names the provider that is set up, and how to choose it', () => {
    process.env.NVIDIA_NIM_API_KEY = 'test-key';
    const answer = providerNotSetUpAnswer('freerouter', 'Code mode cannot run autonomously');
    expect(answer).toContain('The "freerouter" provider is not configured');
    expect(answer).toContain('NVIDIA NIM');
    expect(answer).toContain('--provider nvidia');
    expect(answer).not.toContain('test-key');
  });
});
