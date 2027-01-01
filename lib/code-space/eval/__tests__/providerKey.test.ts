// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { providerKeyMissing } from '../runAttempt';

// A comparison whose provider has no key never starts: the check is the runtime's own fact, not the words of its reply.

let state: string;
let root: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ['OPENAI_API_KEY', 'NVIDIA_NIM_API_KEY_1', 'NVIDIA_NIM_API_KEY'];

beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-key-state-'));
  root = await mkdtemp(path.join(os.tmpdir(), 'cs-key-root-'));
  for (const name of ['CODOPTIC_STATE_DIR', ...KEYS]) saved[name] = process.env[name];
  process.env.CODOPTIC_STATE_DIR = state;
  for (const name of KEYS) delete process.env[name];
});
afterEach(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(state, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

describe('a comparison needs its provider key before it starts', () => {
  it('names the provider that has no key, and starts nothing', async () => {
    const message = await providerKeyMissing({ providerId: 'openai', model: 'gpt-x', apiKey: '' }, root);
    expect(message).toMatch(/"openai" provider has no key set, so nothing was compared/);
  });

  it('is fine when the person gave a key for this comparison', async () => {
    expect(await providerKeyMissing({ providerId: 'openai', model: 'gpt-x', apiKey: 'sk-test-not-real' }, root)).toBeNull();
  });

  it('is fine when the key is in the environment', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    expect(await providerKeyMissing({ providerId: 'openai', model: 'gpt-x', apiKey: '' }, root)).toBeNull();
  });

  it('a local model needs no key', async () => {
    expect(await providerKeyMissing({ providerId: 'local', model: 'any', apiKey: '' }, root)).toBeNull();
  });
});
