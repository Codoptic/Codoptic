import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { ACCOUNT, type GoogleDeps } from '../client';
import { startGoogleConnect, googleStatus } from '../signIn';

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async () => { throw new Error('a test called the global fetch'); }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A secret store in memory, with the same shape the sign-in uses. */
function memorySecrets(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial));
  return {
    get: async (account: string) => map.get(account) ?? null,
    set: async (account: string, value: string) => void map.set(account, value),
    remove: async (account: string) => void map.delete(account),
  };
}

/** Plays the browser: sends the reply to the loopback listener on 127.0.0.1, and returns its status and words. */
function browserReply(url: string): Promise<{ status: number; body: string }> {
  const authorize = new URL(url);
  const redirect = new URL(authorize.searchParams.get('redirect_uri') ?? '');
  const query = new URLSearchParams({ code: 'good-code', state: authorize.searchParams.get('state') ?? '' });
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: Number(redirect.port), path: `/?${query}` }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
  });
}

describe('a failed Google sign-in is kept for the card and the tab does not say all is well', () => {
  it('an exchange refused by Google is recorded, and the browser is told it failed', async () => {
    const secrets = memorySecrets({ [ACCOUNT.clientId]: 'client.apps.googleusercontent.com', [ACCOUNT.clientSecret]: 'not-a-real-secret' });
    const fetchStub = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      throw new Error('unexpected call');
    });
    const deps: GoogleDeps = { fetch: fetchStub as unknown as typeof fetch, secrets: secrets as unknown as GoogleDeps['secrets'], timeoutMs: 2_000 };
    const { url } = await startGoogleConnect(deps, ['gmail']);
    const reply = await browserReply(url);
    expect(reply.body).not.toMatch(/Connected/);
    expect(reply.body).toMatch(/could not finish the sign-in/);
    let failure: string | undefined;
    for (let i = 0; i < 200 && !failure; i++) {
      failure = (await googleStatus({ secrets: secrets as unknown as GoogleDeps['secrets'] })).lastFailure;
      if (!failure) await new Promise((done) => setTimeout(done, 10));
    }
    expect(failure).toMatch(/Google did not finish the sign-in/);
  });
});
