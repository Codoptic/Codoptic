import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { ACCOUNT, MicrosoftError, checkTenant, retryAfterMs, tokenError } from '../client';
import { disconnectMicrosoft, microsoftStatus as status, saveMicrosoftClient, startMicrosoftConnect } from '../signIn';
import { appsNeedingSignIn, appsOn, scopesFor, MICROSOFT_APPS } from '../scopes';
import { GOOD_CODE, STAND_IN_CLIENT_ID, fakeSecrets, microsoftStandIn } from './standIn';

/** The test never reaches a real address: the only fetch is the stand-in's. A call to the global fetch fails the test. */
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async () => { throw new Error('a test called the global fetch'); }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Plays the browser: reads the sign-in address, then sends the reply to the loopback listener on 127.0.0.1 only. */
function browserReply(url: string, overrides: Record<string, string> = {}): Promise<number> {
  const authorize = new URL(url);
  const redirect = new URL(authorize.searchParams.get('redirect_uri') ?? '');
  const query = new URLSearchParams({ code: GOOD_CODE, state: authorize.searchParams.get('state') ?? '', ...overrides });
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: Number(redirect.port), path: `/?${query}` }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
  });
}

async function waitFor(check: () => boolean, ms = 2000) {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
}

describe('sign-in address, PKCE and the redirect', () => {
  it('uses common unless a tenant is given, with PKCE S256, offline access and the person’s scopes', async () => {
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    const { url } = await startMicrosoftConnect({ fetch: net.fetch, secrets, ttlMs: 2000 }, ['mail']);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('scope')).toContain('offline_access');
    expect(u.searchParams.get('scope')).toContain('https://graph.microsoft.com/Mail.Send');
    expect(u.searchParams.get('scope')).not.toContain('Calendars');
    // The sign-in address is localhost with a port; the listener itself is on 127.0.0.1 (Microsoft ignores the port for localhost).
    expect(u.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/$/);
  });

  it('a tenant given is used in place of common', async () => {
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.tenant]: 'contoso.example' });
    const { url } = await startMicrosoftConnect({ fetch: microsoftStandIn().fetch, secrets, ttlMs: 2000 }, ['mail']);
    expect(url).toContain('/contoso.example/oauth2/v2.0/authorize');
  });
});

describe('the sign-in round trip', () => {
  it('a reply with the right state exchanges the code with the verifier, saves the refresh token and the account', async () => {
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    const { url } = await startMicrosoftConnect({ fetch: net.fetch, secrets, ttlMs: 3000 }, ['mail', 'calendar']);
    net.challenge = new URL(url).searchParams.get('code_challenge') ?? undefined;
    expect(await browserReply(url)).toBe(200);
    await waitFor(() => secrets.map.has(ACCOUNT.account));
    expect(secrets.map.get(ACCOUNT.refresh)).toBe('rt-0');
    expect(secrets.map.get(ACCOUNT.account)).toBe('person@example.com');
    const exchange = net.seen.find((s) => s.body.includes('grant_type=authorization_code'));
    expect(exchange?.body).not.toContain('client_secret');
    expect(createHash('sha256').update(new URLSearchParams(exchange?.body).get('code_verifier') ?? '').digest('base64url')).toBe(net.challenge);
  });

  it('a reply with the wrong state is refused and no code is exchanged', async () => {
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    const { url } = await startMicrosoftConnect({ fetch: net.fetch, secrets, ttlMs: 3000 }, ['mail']);
    expect(await browserReply(url, { state: 'wrong' })).toBe(400);
    await new Promise((r) => setTimeout(r, 50));
    expect(net.seen.some((s) => s.body.includes('grant_type=authorization_code'))).toBe(false);
    expect(secrets.map.has(ACCOUNT.refresh)).toBe(false);
  });
});

describe('refresh tokens are replaced, and the new one is saved before the old one is forgotten', () => {
  it('a refresh that returns a new refresh token saves it', async () => {
    const { accessToken, resolve } = await import('../client');
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' });
    net.refresh = 'rt-0';
    await accessToken(resolve({ fetch: net.fetch, secrets }), {}, true);
    expect(secrets.map.get(ACCOUNT.refresh)).toBe('rt-1');
  });

  it('when saving the new refresh token fails, the old one is still there', async () => {
    const { accessToken, resolve } = await import('../client');
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-0' }, ACCOUNT.refresh);
    await expect(accessToken(resolve({ fetch: net.fetch, secrets }), {}, true)).rejects.toThrow('keychain refused');
    expect(secrets.map.get(ACCOUNT.refresh)).toBe('rt-0');
  });

  it('a sign-in Microsoft refuses as expired is dropped and marked as ended by Microsoft', async () => {
    const { accessToken, resolve } = await import('../client');
    const net = microsoftStandIn();
    net.refresh = '';
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID, [ACCOUNT.refresh]: 'rt-old' });
    await expect(accessToken(resolve({ fetch: net.fetch, secrets }), {}, true)).rejects.toMatchObject({ code: 'revoked' });
    expect(secrets.map.has(ACCOUNT.refresh)).toBe(false);
    expect(secrets.map.has(ACCOUNT.ended)).toBe(true);
  });
});

describe('errors in words', () => {
  it('each Microsoft refusal gets its own sentence, and no code is shown', () => {
    expect(tokenError(400, 'AADSTS50011: The reply URL specified in the request does not match').message).toMatch(/http:\/\/localhost/);
    expect(tokenError(400, 'AADSTS65001: The user has not consented').message).toMatch(/administrator/);
    expect(tokenError(400, 'AADSTS50020: user account from a different tenant').message).toMatch(/tenant/);
    expect(tokenError(400, 'AADSTS50133: session invalid due to clock').message).toMatch(/clock/);
    expect(tokenError(500, 'something else').message).toMatch(/HTTP 500/);
    for (const code of ['AADSTS50011', 'AADSTS65001', 'AADSTS50020', 'AADSTS50133']) expect(tokenError(400, code).message).not.toContain('AADSTS');
  });

  it('a consent that is declined says so, without a retry', async () => {
    const net = microsoftStandIn();
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    const { url } = await startMicrosoftConnect({ fetch: net.fetch, secrets, ttlMs: 3000 }, ['mail']);
    const u = new URL(url);
    const redirect = new URL(u.searchParams.get('redirect_uri') ?? '');
    await new Promise<void>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: Number(redirect.port), path: `/?error=access_denied&state=${u.searchParams.get('state')}` }, (res) => { res.resume(); res.on('end', () => resolve()); });
      req.on('error', reject);
    });
    expect(net.seen.filter((s) => s.url.includes('/token')).length).toBe(0);
  });
});

describe('the client and the tenant are checked before any address is used', () => {
  it('a client id that is not a GUID is refused; a tenant must be a GUID or a domain', async () => {
    const secrets = fakeSecrets();
    await expect(saveMicrosoftClient({ clientId: 'not-a-guid' }, { secrets })).rejects.toBeInstanceOf(MicrosoftError);
    expect(checkTenant('')).toBeUndefined();
    expect(checkTenant('contoso.example')).toBe('contoso.example');
    expect(() => checkTenant('evil.example/../x')).toThrow(MicrosoftError);
    expect(() => checkTenant('https://evil.example')).toThrow(MicrosoftError);
  });

  it('a new app id removes the old sign-in', async () => {
    const secrets = fakeSecrets({ [ACCOUNT.refresh]: 'rt-0', [ACCOUNT.account]: 'x@example.com' });
    await saveMicrosoftClient({ clientId: STAND_IN_CLIENT_ID }, { secrets });
    expect(secrets.map.has(ACCOUNT.refresh)).toBe(false);
    expect(secrets.map.get(ACCOUNT.clientId)).toBe(STAND_IN_CLIENT_ID);
  });
});

describe('status, disconnect and the switches', () => {
  it('not connected, connected, and ended by Microsoft are told apart', async () => {
    const secrets = fakeSecrets({ [ACCOUNT.clientId]: STAND_IN_CLIENT_ID });
    expect(await status({ secrets })).toMatchObject({ configured: true, connected: false, ended: false });
    secrets.map.set(ACCOUNT.refresh, 'rt-0');
    expect(await status({ secrets })).toMatchObject({ connected: true });
    await disconnectMicrosoft({ secrets });
    expect(secrets.map.has(ACCOUNT.refresh)).toBe(false);
  });

  it('every app is off by default, and channels is the one that needs an administrator', () => {
    expect(appsOn()).toEqual([]);
    expect(MICROSOFT_APPS.channels.needsAdmin).toBe(true);
    expect(Object.values(MICROSOFT_APPS).filter((a) => a.needsAdmin).length).toBe(1);
  });

  it('a newly switched-on app needs a sign-in only for what it adds', () => {
    const granted = scopesFor(['mail']);
    expect(appsNeedingSignIn(granted.map((s) => s), ['mail'])).toEqual([]);
    expect(appsNeedingSignIn(granted, ['mail', 'files'])).toEqual(['files']);
  });

  it('a throttling wait is read from seconds only', () => {
    expect(retryAfterMs('3')).toBe(3000);
    expect(retryAfterMs(null)).toBe(0);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT')).toBe(0);
  });
});
