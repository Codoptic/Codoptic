import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretKeychain, type SecurityRunner } from '../mcp/keychain';
import { TokenStore } from '../mcp/oauth';
import { keychainKeyProvider } from '../mcp/secretVault';

// B: listing servers must not touch the Keychain. It is used only to open something sealed, or to write.

let dir: string;
let file: string;
let calls: string[][];
let run: SecurityRunner;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-touch-'));
  file = path.join(dir, 'mcp-tokens.json');
  calls = [];
  run = async (args) => {
    calls.push(args);
    return { code: 44, stdout: '', stderr: '' };
  };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const keyed = () => new TokenStore(file, keychainKeyProvider(new SecretKeychain(run)));

describe('the Keychain is touched only when needed', () => {
  it('reading with no file does not call the Keychain', async () => {
    await keyed().read('k');
    expect(calls).toEqual([]);
  });

  it('reading a file with nothing sealed (only older plain entries) does not call the Keychain', async () => {
    await writeFile(file, JSON.stringify({ k: { tokens: { access_token: 'a', token_type: 'bearer' } } }), { mode: 0o600 });
    expect((await keyed().read('k')).tokens?.access_token).toBe('a');
    expect(calls).toEqual([]);
  });
});
