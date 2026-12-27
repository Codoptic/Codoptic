import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretKeychain, type SecurityRunner } from '../mcp/keychain';
import { TokenStore } from '../mcp/oauth';
import { keychainKeyProvider, KEY_ACCOUNT } from '../mcp/secretVault';
import { setSecret, resolveSecretHeaders } from '../mcp/secretRefs';

// Sign-in secrets: one Keychain key, one encrypted 0600 file. These tests use a fake `security`; none touches the real Keychain.

function fakeSecurity() {
  const items = new Map<string, string>();
  const argvSeen: string[][] = [];
  const stdinSeen: string[] = [];
  const run: SecurityRunner = async (args, stdin) => {
    argvSeen.push(args);
    if (args[0] === '-i') {
      stdinSeen.push(stdin ?? '');
      const match = /-a "((?:[^"\\]|\\.)*)" -w "((?:[^"\\]|\\.)*)"/.exec(stdin ?? '');
      if (!match) return { code: 1, stdout: '', stderr: '' };
      const unq = (w: string) => w.replace(/\\(.)/g, '$1');
      items.set(unq(match[1] ?? ''), unq(match[2] ?? ''));
      return { code: 0, stdout: '', stderr: '' };
    }
    const account = args[args.indexOf('-a') + 1] ?? '';
    if (args[0] === 'find-generic-password') {
      if (!items.has(account)) return { code: 44, stdout: '', stderr: '' };
      return { code: 0, stdout: `${items.get(account)}\n`, stderr: '' };
    }
    if (args[0] === 'delete-generic-password') {
      items.delete(account);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: '' };
  };
  return { run, items, argvSeen, stdinSeen };
}

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-vault-'));
  file = path.join(dir, 'mcp-tokens.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const keyed = (fake: ReturnType<typeof fakeSecurity>) => new TokenStore(file, keychainKeyProvider(new SecretKeychain(fake.run)));

describe('the sealed sign-in file', () => {
  it('stores a 20,000-character secret and reads it back exactly', async () => {
    const fake = fakeSecurity();
    const store = keyed(fake);
    const big = 'x'.repeat(20_000);
    await store.update('k:docs', { tokens: { access_token: big, token_type: 'bearer' } });
    expect((await store.read('k:docs')).tokens?.access_token).toBe(big);
  });

  it('round-trips non-ASCII text exactly', async () => {
    const store = keyed(fakeSecurity());
    const text = 'naïve café 東京 🔑';
    await store.update('k:docs', { tokens: { access_token: text, token_type: 'bearer' } });
    expect((await store.read('k:docs')).tokens?.access_token).toBe(text);
  });

  it('never puts the key or any secret in an argument list, and the file holds no plain secret', async () => {
    const fake = fakeSecurity();
    const store = keyed(fake);
    await store.update('k:docs', { tokens: { access_token: 'plain-token-value', token_type: 'bearer' } });
    for (const argv of fake.argvSeen) expect(argv.join(' ')).not.toContain('plain-token-value');
    expect(await readFile(file, 'utf8')).not.toContain('plain-token-value');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(fake.items.get(KEY_ACCOUNT)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a tampered file is refused, not read', async () => {
    const fake = fakeSecurity();
    const store = keyed(fake);
    await store.update('k:docs', { tokens: { access_token: 'abc', token_type: 'bearer' } });
    const body = JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;
    const sealed = body['k:docs'] ?? '';
    body['k:docs'] = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await writeFile(file, JSON.stringify(body));
    await expect(store.read('k:docs')).rejects.toMatchObject({ code: 'mcp_secret_unreadable' });
  });

  it('an entry moved to another account name does not open', async () => {
    const fake = fakeSecurity();
    const store = keyed(fake);
    await store.update('k:docs', { tokens: { access_token: 'abc', token_type: 'bearer' } });
    const body = JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;
    body['k:other'] = body['k:docs'] ?? '';
    await writeFile(file, JSON.stringify(body));
    await expect(store.read('k:other')).rejects.toMatchObject({ code: 'mcp_secret_unreadable' });
  });

  it('a lost key with a sealed file is said plainly, and the file is not overwritten', async () => {
    const fake = fakeSecurity();
    const store = keyed(fake);
    await store.update('k:docs', { tokens: { access_token: 'keep', token_type: 'bearer' } });
    const before = await readFile(file, 'utf8');
    fake.items.delete(KEY_ACCOUNT);
    await expect(store.update('k:other', { tokens: { access_token: 'new', token_type: 'bearer' } })).rejects.toMatchObject({ code: 'mcp_key_lost' });
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('two writers at once both keep their entries', async () => {
    const fake = fakeSecurity();
    const one = keyed(fake);
    const two = keyed(fake);
    await Promise.all([
      one.update('k:a', { tokens: { access_token: 'A', token_type: 'bearer' } }),
      two.update('k:b', { tokens: { access_token: 'B', token_type: 'bearer' } }),
      one.update('k:c', { tokens: { access_token: 'C', token_type: 'bearer' } }),
    ]);
    expect((await one.read('k:a')).tokens?.access_token).toBe('A');
    expect((await one.read('k:b')).tokens?.access_token).toBe('B');
    expect((await one.read('k:c')).tokens?.access_token).toBe('C');
  });

  it('moves an existing plain file into the sealed file on first use', async () => {
    await writeFile(file, JSON.stringify({ 'k:docs': { tokens: { access_token: 'old', token_type: 'bearer' } } }));
    const fake = fakeSecurity();
    const store = keyed(fake);
    expect((await store.read('k:docs')).tokens?.access_token).toBe('old');
    await store.update('k:docs', {});
    expect(await readFile(file, 'utf8')).not.toContain('"old"');
    expect((await store.read('k:docs')).tokens?.access_token).toBe('old');
  });

  it('without a Keychain the file holds the entries as before, mode 0600', async () => {
    const store = new TokenStore(file);
    expect(store.backend()).toBe('file');
    await store.update('k:docs', { tokens: { access_token: 'file-token', token_type: 'bearer' } });
    expect(await readFile(file, 'utf8')).toContain('file-token');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});

describe('secret references in server headers', () => {
  it('fills a reference from the store, and fails naming a missing secret', async () => {
    const store = new TokenStore(file);
    await setSecret(store, 'docs', 'tok-123');
    const ok = await resolveSecretHeaders({ Authorization: 'Bearer {secret:docs}' }, store);
    expect(ok).toEqual({ ok: true, headers: { Authorization: 'Bearer tok-123' } });
    const missing = await resolveSecretHeaders({ Authorization: 'Bearer {secret:nope}' }, store);
    expect(missing).toMatchObject({ ok: false, code: 'mcp_secret_missing' });
    expect(JSON.stringify(missing)).not.toContain('tok-123');
  });
});
