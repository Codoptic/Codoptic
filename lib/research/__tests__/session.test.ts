import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FREE_ROUTER_ALIASES, freeRouterModelLadder } from '@/lib/agent/providers/freerouter';
import { sessionFromBody } from '../session';

const NAMES = ['FREE_ROUTER_MODEL', 'NVIDIA_NIM_MODEL', 'OPENROUTER_MODEL'];

beforeEach(() => { for (const name of NAMES) vi.stubEnv(name, ''); });
afterEach(() => vi.unstubAllEnvs());

describe('the model a follow-up runs on when none is named', () => {
  it('is a FreeRouter alias, so other models are tried when one has left the gateway', async () => {
    const got = await sessionFromBody({ apiKey: 'test-key' });
    expect(got.ok && got.session.model).toBeTruthy();
    if (!got.ok) return;
    expect(FREE_ROUTER_ALIASES as readonly string[]).toContain(got.session.model);
    expect(freeRouterModelLadder(got.session.model, {}).length).toBeGreaterThan(1);
  });

  it('is the chosen provider\'s own model, never FreeRouter\'s', async () => {
    const got = await sessionFromBody({ providerId: 'nvidia', apiKey: 'test-key' });
    expect(got.ok && got.session.model).toMatch(/^nvidia\/nemotron/);
  });

  it('keeps the model that was asked for, and says so plainly when a provider has no default', async () => {
    const named = await sessionFromBody({ providerId: 'openrouter', model: 'some/model', apiKey: 'test-key' });
    expect(named.ok && named.session.model).toBe('some/model');
    const none = await sessionFromBody({ providerId: 'openrouter', apiKey: 'test-key' });
    expect(none).toEqual({ ok: false, error: expect.stringContaining('No model is chosen for openrouter') });
  });
});
