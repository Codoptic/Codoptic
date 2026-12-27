import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveProviderApiKey } from '../credentials';
import { providerKeyState, removeProviderKey, savedProviderKey, saveProviderKey, savedKeysFile } from '../savedKeys';

const KEY = 'sk-saved-canary-0123456789';
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-saved-keys-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  delete process.env.OPENAI_API_KEY;
});

afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  delete process.env.OPENAI_API_KEY;
  rmSync(dir, { recursive: true, force: true });
});

describe('model provider keys saved from Settings', () => {
  it('is used only when the environment has no key, and the environment wins when it has one', async () => {
    expect(resolveProviderApiKey('openai')).toBe('');
    expect(await saveProviderKey('openai', KEY)).toBeNull();
    expect(resolveProviderApiKey('openai')).toBe(KEY);
    expect(providerKeyState('openai')).toEqual({ state: 'saved', fromEnv: false });
    process.env.OPENAI_API_KEY = 'sk-environment-key-0123456789';
    expect(resolveProviderApiKey('openai')).toBe('sk-environment-key-0123456789');
    expect(providerKeyState('openai')).toEqual({ state: 'env', fromEnv: true });
  });

  it('is kept in a 0600 file in the state folder', async () => {
    await saveProviderKey('openai', KEY);
    expect(savedKeysFile().startsWith(dir)).toBe(true);
    expect(statSync(savedKeysFile()).mode & 0o777).toBe(0o600);
  });

  it('refuses a key of the wrong shape, and the reason never repeats it', async () => {
    for (const bad of ['short', `has space ${KEY}`, `${KEY}\n`, 'x'.repeat(501)]) {
      const reason = await saveProviderKey('openai', bad);
      expect(reason).toMatch(/8 to 500 characters/);
      expect(reason).not.toContain(bad.slice(0, 12));
    }
    expect(resolveProviderApiKey('openai')).toBe('');
  });

  it('is removed on its own, and removing it leaves the environment alone', async () => {
    process.env.OPENAI_API_KEY = 'sk-environment-key-0123456789';
    await saveProviderKey('openai', KEY);
    expect(await removeProviderKey('openai')).toBe(true);
    expect(await removeProviderKey('openai')).toBe(false);
    expect(resolveProviderApiKey('openai')).toBe('sk-environment-key-0123456789');
  });

  it('keeps both of two keys saved at the same moment', async () => {
    await Promise.all([saveProviderKey('openai', 'first-key-1234'), saveProviderKey('mistral', 'second-key-1234')]);
    expect([savedProviderKey('openai'), savedProviderKey('mistral')]).toEqual(['first-key-1234', 'second-key-1234']);
  });
});
