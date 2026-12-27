import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LoopbackOAuthProvider, TokenStore } from '../mcp/oauth';

// M7: credentials belong to one authorisation server. Another issuer never sees them, and registration says it is a native app.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-issuer-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const redirect = new URL('http://127.0.0.1:9/callback');
const tokens = { access_token: 'secret-a', token_type: 'bearer' };

describe('credentials per issuer', () => {
  it('a token saved for one issuer is not offered to another', async () => {
    const store = new TokenStore(path.join(dir, 'tokens.json'));
    let issuer = 'https://auth-a.test';
    const provider = new LoopbackOAuthProvider(store, 'k', redirect, undefined, { issuerOf: async () => issuer });
    await provider.saveTokens(tokens);
    expect(await provider.tokens()).toEqual(tokens);
    issuer = 'https://auth-b.test';
    expect(await provider.tokens()).toBeUndefined();
  });

  it('a write for another issuer replaces the old credentials instead of merging them', async () => {
    const store = new TokenStore(path.join(dir, 'tokens.json'));
    let issuer = 'https://auth-a.test';
    const provider = new LoopbackOAuthProvider(store, 'k', redirect, undefined, { issuerOf: async () => issuer });
    await provider.saveClientInformation({ client_id: 'client-a', client_secret: 'old' } as never);
    await provider.saveTokens(tokens);
    issuer = 'https://auth-b.test';
    await provider.saveTokens({ access_token: 'secret-b', token_type: 'bearer' });
    const stored = await store.read('k');
    expect(stored.issuer).toBe('https://auth-b.test');
    expect(stored.client).toBeUndefined();
    expect(stored.tokens?.access_token).toBe('secret-b');
  });

  it('registers as a native application', () => {
    const provider = new LoopbackOAuthProvider(new TokenStore(path.join(dir, 't.json')), 'k', redirect);
    expect((provider.clientMetadata as { application_type?: string }).application_type).toBe('native');
  });
});
