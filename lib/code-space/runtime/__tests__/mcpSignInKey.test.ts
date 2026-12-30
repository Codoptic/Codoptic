import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpServerSpec, McpServerSpec } from '../mcp/configFile';
import { TokenStore, tokenKey } from '../mcp/oauth';
import { moveFolderSignInsAway, personSignInKey, signInKeyFor, signInKeysFor } from '../mcp/signInKey';

// One sign-in per person-list server, under the person-wide key. A folder's old sign-in is read only for the same address,
// and a sweep never touches another folder's sign-in for a different address, nor a stored secret.

let scratch: string;
let store: TokenStore;
const rootA = '/work/alpha';
const rootB = '/work/beta';
const url = 'https://mcp.example.test/mcp';

const personal = (overrides: Partial<HttpServerSpec> = {}): HttpServerSpec => ({
  transport: 'http',
  name: 'docs',
  scope: 'user',
  url,
  headers: {},
  timeoutMs: 30_000,
  disabled: false,
  ...overrides,
});

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'signin-key-'));
  store = new TokenStore(path.join(scratch, 'tokens.json'));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('sign-in keys for a person-list server', () => {
  it('reads the person-wide sign-in once there is one', async () => {
    await store.update(personSignInKey('docs'), { tokens: { access_token: 'x', token_type: 'Bearer' } });
    expect(await signInKeyFor(store, rootA, personal())).toBe(personSignInKey('docs'));
  });

  it('keeps reading an earlier folder sign-in for the same address until reconnect', async () => {
    await store.update(tokenKey(rootA, 'docs'), { tokens: { access_token: 'x', token_type: 'Bearer' }, serverUrl: url });
    expect(await signInKeyFor(store, rootA, personal())).toBe(tokenKey(rootA, 'docs'));
  });

  it('does not read a folder sign-in made for a different address', async () => {
    await store.update(tokenKey(rootA, 'docs'), { tokens: { access_token: 'x', token_type: 'Bearer' }, serverUrl: 'https://other.example.test/mcp' });
    expect(await signInKeyFor(store, rootA, personal())).toBe(personSignInKey('docs'));
  });

  it('a project server never reads the person-wide sign-in', async () => {
    await store.update(personSignInKey('docs'), { tokens: { access_token: 'x', token_type: 'Bearer' } });
    expect(await signInKeyFor(store, rootA, personal({ scope: 'project' }))).toBe(tokenKey(rootA, 'docs'));
  });

  it('resolves one key per remote server for a run', async () => {
    const stdio: McpServerSpec = { transport: 'stdio', name: 'local', scope: 'user', command: 'node', args: [], env: {}, timeoutMs: 30_000, disabled: false };
    const keys = await signInKeysFor(store, rootB, [personal(), stdio]);
    expect(keys.get('docs')).toBe(personSignInKey('docs'));
    expect(keys.has('local')).toBe(false);
  });

  it('moves folder sign-ins for the same address away and keeps the rest', async () => {
    await store.update(personSignInKey('docs'), { tokens: { access_token: 'p', token_type: 'Bearer' }, serverUrl: url });
    await store.update(tokenKey(rootA, 'docs'), { tokens: { access_token: 'a', token_type: 'Bearer' }, serverUrl: url });
    await store.update(tokenKey(rootB, 'docs'), { tokens: { access_token: 'b', token_type: 'Bearer' }, serverUrl: 'https://other.example.test/mcp' });
    await store.update('secret:docs', { secret: 'kept-value' });
    await moveFolderSignInsAway(store, 'docs', url);
    const keys = await store.keys();
    expect(keys).toContain(personSignInKey('docs'));
    expect(keys).not.toContain(tokenKey(rootA, 'docs'));
    expect(keys).toContain(tokenKey(rootB, 'docs'));
    expect(keys).toContain('secret:docs');
    expect((await store.read('secret:docs')).secret).toBe('kept-value');
  });
});

describe('the sign-in the Plugins page reads', () => {
  it('finds a folder sign-in for the same address when there is no person-wide one, and reads nothing else', async () => {
    const { signInKeyOf } = await import('../mcp/signInKey');
    const spec = personal();
    expect(await signInKeyOf(store, spec)).toBe(personSignInKey('docs'));
    await store.update(tokenKey(rootA, 'docs'), { tokens: { access_token: 'x', token_type: 'Bearer' }, serverUrl: url });
    expect(await signInKeyOf(store, spec)).toBe(tokenKey(rootA, 'docs'));
    await store.update(tokenKey(rootB, 'docs'), { tokens: { access_token: 'y', token_type: 'Bearer' }, serverUrl: 'https://other.example.test/mcp' });
    expect(await signInKeyOf(store, spec)).toBe(tokenKey(rootA, 'docs'));
  });
});
