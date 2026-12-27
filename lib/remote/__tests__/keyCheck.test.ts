import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const provider = vi.hoisted(() => ({ validate: vi.fn(async (_model: string): Promise<{ ok: boolean; error?: string }> => ({ ok: true })) }));
vi.mock('@/lib/agent/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/providers')>()),
  makeProvider: vi.fn(() => provider),
}));
const search = vi.hoisted(() => ({ testSearchProvider: vi.fn(async (_target: string): Promise<string> => 'Exa answered in a moment with one result.') }));
vi.mock('@/lib/search/webSearch', () => ({ testSearchProvider: search.testSearchProvider }));

import { saveProviderKey } from '@/lib/agent/providers/savedKeys';
import { checkKey } from '../settingsKeys';

const CANARY = 'sk-canary-check-never-shown-0123';
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-key-check-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  delete process.env.OPENAI_API_KEY;
  provider.validate.mockReset();
  provider.validate.mockResolvedValue({ ok: true });
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe('the phone’s Test for a saved key', () => {
  it('says it works when the provider accepts the saved key, and never shows the key', async () => {
    await saveProviderKey('openai', CANARY);
    const result = await checkKey('openai');
    expect(result).toEqual({ ok: true, said: expect.stringMatching(/^Works/) });
    expect(provider.validate).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });

  it('gives the plain reason when the provider refuses, with the key taken out of it', async () => {
    await saveProviderKey('openai', CANARY);
    provider.validate.mockResolvedValue({ ok: false, error: `Rejected the key ${CANARY}` });
    const result = await checkKey('openai');
    expect(result.ok).toBe(false);
    expect(result.said).toContain('Rejected');
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });

  it('says there is no key to test, and asks nothing of the provider', async () => {
    const result = await checkKey('openai');
    expect(result).toMatchObject({ ok: false });
    expect(result.said).toMatch(/No key/);
    expect(provider.validate).not.toHaveBeenCalled();
  });

  it('tests a search key with the same search the Mac runs', async () => {
    const result = await checkKey('exa');
    expect(search.testSearchProvider).toHaveBeenCalledWith('exa');
    expect(result).toEqual({ ok: true, said: 'Exa answered in a moment with one result.' });
  });
});
