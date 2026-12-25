import { describe, expect, it } from 'vitest';
import type { ProviderConfig } from '@/lib/state/store';
import { modelInUse, providerRunFields, providerStatus } from './providerCatalog';
import { sectionFromHash } from './SettingsPage';

const cloud: ProviderConfig = { provider: 'openai', model: 'gpt-x', apiKey: '' };
const local: ProviderConfig = {
  provider: 'local',
  model: '',
  apiKey: '',
  localBaseUrl: 'http://localhost:11434/v1',
  localModelName: 'llama3.2',
  localApiKey: 'secret-local',
  localTemperature: 0.2,
  localContextLength: 8192,
};

describe('providerStatus', () => {
  it('says a key is missing only when the server has said it holds none', () => {
    expect(providerStatus(cloud)).toBe('untested');
    expect(providerStatus(cloud, undefined, new Set())).toBe('needs-key');
    expect(providerStatus(cloud, undefined, new Set(['openai']))).toBe('key-set');
  });

  it('is not checked yet when a key is typed but not checked', () => {
    expect(providerStatus({ ...cloud, apiKey: 'sk-test' })).toBe('untested');
  });

  it('is ready only after a passing check, and unreachable after a failing one', () => {
    expect(providerStatus(cloud, { ok: true, checkedAt: 1 })).toBe('ready');
    expect(providerStatus(cloud, { ok: false, error: 'nope', checkedAt: 1 })).toBe('unreachable');
  });

  it('treats a local server as not checked until its test runs', () => {
    expect(providerStatus(local)).toBe('untested');
    expect(providerStatus(local, { ok: true, checkedAt: 1 })).toBe('ready');
  });
});

describe('providerRunFields', () => {
  it('sends the local server address, name, key and sampling for a local provider', () => {
    expect(providerRunFields(local)).toEqual({
      provider: 'local',
      model: 'llama3.2',
      apiKey: 'secret-local',
      endpoint: 'http://localhost:11434/v1',
      temperature: 0.2,
      maxTokens: 8192,
    });
  });

  it('sends the typed model name for a custom-model provider', () => {
    const fields = providerRunFields({ ...cloud, provider: 'deepseek', customModel: 'deepseek-v4-pro' });
    expect(fields.model).toBe('deepseek-v4-pro');
    expect(fields).not.toHaveProperty('temperature');
  });
});

describe('modelInUse', () => {
  it('names the model the next run uses', () => {
    expect(modelInUse(cloud)).toBe('gpt-x');
    expect(modelInUse(local)).toBe('llama3.2');
    expect(modelInUse({ ...local, localModelName: '' })).toBe('no model name set');
  });
});

describe('sectionFromHash', () => {
  it('opens the named section and falls back to Models', () => {
    expect(sectionFromHash('#alerts')).toBe('alerts');
    expect(sectionFromHash('#health')).toBe('health');
    expect(sectionFromHash('')).toBe('models');
    expect(sectionFromHash('#nonsense')).toBe('models');
  });
});
