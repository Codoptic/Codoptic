import { describe, expect, it } from 'vitest';
import { resolveProviderEndpoint } from '../credentials';

describe('resolveProviderEndpoint', () => {
  it('uses the configured endpoint when the client sends none', () => {
    expect(resolveProviderEndpoint('deepseek', undefined, undefined, { DEEPSEEK_ENDPOINT: 'https://ds.example/v1' }))
      .toEqual({ ok: true, endpoint: 'https://ds.example/v1' });
  });

  it('refuses an attacker host paired with the server key', () => {
    const out = resolveProviderEndpoint('freerouter', 'https://evil.example/v1', undefined, {});
    expect(out.ok).toBe(false);
  });

  it('allows any host when the client brings its own key', () => {
    expect(resolveProviderEndpoint('openai', 'https://proxy.example/v1', 'sk-own', {}).ok).toBe(true);
  });

  it('allows the public default and the configured host without a client key', () => {
    expect(resolveProviderEndpoint('nvidia', 'https://integrate.api.nvidia.com/v1', undefined, {}).ok).toBe(true);
    expect(resolveProviderEndpoint('foundry', 'https://me.openai.azure.com/x', undefined, { FOUNDRY_ENDPOINT: 'https://me.openai.azure.com/' }).ok).toBe(true);
  });

  it('allows loopback only for local', () => {
    expect(resolveProviderEndpoint('local', 'http://127.0.0.1:11434/v1', undefined, {}).ok).toBe(true);
    expect(resolveProviderEndpoint('openai', 'http://127.0.0.1:9999/v1', undefined, {}).ok).toBe(false);
  });

  it('rejects non-http schemes', () => {
    expect(resolveProviderEndpoint('local', 'file:///etc/passwd', 'k', {}).ok).toBe(false);
  });
});
