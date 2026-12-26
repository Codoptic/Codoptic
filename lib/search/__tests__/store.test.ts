import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { addSearchKey, anyOwnSearchKey, ownSearchPool, readSearchKeys, removeSearchKey, searchFolder, searchSettingsView, setDuckDuckGoEnabled } from '../store';

const NAMES = ['EXA_API_KEY', 'EXA_API_KEY_1', 'TAVILY_API_KEY', 'BRAVE_SEARCH_API_KEY', 'FIRECRAWL_API_KEY', 'CODOPTIC_STATE_DIR'];
let state: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
  for (const n of NAMES) delete process.env[n];
  state = await mkdtemp(path.join(os.tmpdir(), 'search-store-'));
  process.env.CODOPTIC_STATE_DIR = state;
  resetKeyPools();
});

afterEach(async () => {
  resetKeyPools();
  await rm(state, { recursive: true, force: true });
  for (const n of NAMES) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

describe('search keys added in Settings', () => {
  it('stores a key write-only, owner-readable only, and never returns it in the view', async () => {
    expect(await addSearchKey('exa', '  exa-secret-123  ')).toBe(true);
    const file = path.join(searchFolder(), 'keys.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, 'utf8')).toContain('exa-secret-123');
    const view = JSON.stringify(await searchSettingsView());
    expect(view).not.toContain('exa-secret-123');
    expect((await searchSettingsView()).providers.find((p) => p.id === 'exa')).toMatchObject({ state: 'added', added: 1, fromEnv: 0 });
  });

  it('refuses empty, spaced and duplicate keys', async () => {
    expect(await addSearchKey('tavily', '   ')).toBe(false);
    expect(await addSearchKey('tavily', 'two words')).toBe(false);
    expect(await addSearchKey('tavily', 'tvly-1')).toBe(true);
    expect(await addSearchKey('tavily', 'tvly-1')).toBe(false);
    expect((await readSearchKeys()).tavily).toEqual(['tvly-1']);
  });

  it('removes a key by its position and ignores a bad position', async () => {
    await addSearchKey('brave', 'b-1');
    await addSearchKey('brave', 'b-2');
    expect(await removeSearchKey('brave', 5)).toBe(false);
    expect(await removeSearchKey('brave', 0)).toBe(true);
    expect((await readSearchKeys()).brave).toEqual(['b-2']);
  });

  it('reports a provider with env keys as from .env.local, even when none were added here', async () => {
    process.env.TAVILY_API_KEY = 'tvly-env';
    const view = await searchSettingsView();
    expect(view.providers.find((p) => p.id === 'tavily')).toMatchObject({ state: 'env', fromEnv: 1 });
    expect(view.providers.find((p) => p.id === 'firecrawl')).toMatchObject({ state: 'none' });
    expect(await anyOwnSearchKey()).toBe(true);
  });

  it('puts environment keys ahead of keys added in Settings in the pool', async () => {
    process.env.EXA_API_KEY = 'exa-env';
    await addSearchKey('exa', 'exa-ui');
    const pool = await ownSearchPool('exa');
    expect(pool.keys()).toEqual(['exa-env', 'exa-ui']);
    expect(pool.names()).toEqual(['EXA_API_KEY', 'added in Settings']);
  });

  it('keeps DuckDuckGo off until it is switched on', async () => {
    expect((await searchSettingsView()).duckduckgo).toBe(false);
    await setDuckDuckGoEnabled(true);
    expect((await searchSettingsView()).duckduckgo).toBe(true);
  });
});
