import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LoopbackOAuthProvider, TokenStore, issuerIdentity } from '../mcp/oauth';

// A: a discovery that fails (network down, 5xx) means the issuer is unknown: nothing stored is hidden or cleared.
// Only a server that answers with no metadata falls back to its origin.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-issfail-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const redirect = new URL('http://127.0.0.1:9/callback');
const server = 'https://mcp.example.test/mcp';

describe('issuer identity when discovery fails', () => {
  it('a network failure is unknown (null), not the origin', async () => {
    const down = async () => {
      throw new Error('ENOTFOUND');
    };
    expect(await issuerIdentity(server, down as never)()).toBeNull();
  });

  it('a 5xx answer is unknown (null), not the origin', async () => {
    const fiveHundred = async () => new Response('oops', { status: 503 });
    expect(await issuerIdentity(server, fiveHundred as never)()).toBeNull();
  });

  it('a server that answers with no metadata falls back to its origin', async () => {
    const none = async () => new Response('nope', { status: 404 });
    expect(await issuerIdentity(server, none as never)()).toBe('https://mcp.example.test');
  });

  it('while the issuer is unknown, stored credentials are still offered and not cleared', async () => {
    const store = new TokenStore(path.join(dir, 'tokens.json'));
    let issuer: string | null = 'https://auth-a.test';
    const provider = new LoopbackOAuthProvider(store, 'k', redirect, undefined, { issuerOf: async () => issuer });
    await provider.saveTokens({ access_token: 'secret-a', token_type: 'bearer' });
    issuer = null;
    expect(await provider.tokens()).toEqual({ access_token: 'secret-a', token_type: 'bearer' });
    await provider.saveClientInformation({ client_id: 'client-a' } as never);
    const stored = await store.read('k');
    expect(stored.issuer).toBe('https://auth-a.test');
    expect(stored.tokens?.access_token).toBe('secret-a');
  });
});
