import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { ORIGINAL_SCOPES, appsOn, scopesFor, GOOGLE_APPS } from '../scopes';
import { startGoogleConnect, disconnectGoogle } from '../signIn';
import { googleTools } from '../../tic/connectors/google';
import { ACCOUNT } from '../client';
import { TODAYS_STORED_FORM, fakeSecrets, standIn, STAND_IN_REFRESH } from './standIn';

const ctx = { ticId: 'test', via: 'mac' as const };

/** Opens the consent address, then sends the callback the way Google would: the state is read from the address. */
function answer(redirect: string, state: string, code: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(`${redirect}?state=${encodeURIComponent(state)}&code=${code}`, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    }).on('error', reject);
  });
}

async function finish(url: string, secrets: ReturnType<typeof fakeSecrets>, net: ReturnType<typeof standIn>) {
  const params = new URL(url).searchParams;
  const status = await answer(params.get('redirect_uri')!, params.get('state')!, 'code-1');
  expect(status).toBe(200);
  await new Promise<void>((resolve) => {
    const tick = () => (net.seen.some((s) => s.url.startsWith('https://gmail.googleapis.com')) || secrets.data.has(ACCOUNT.email) ? resolve() : setImmediate(tick));
    tick();
  });
  return params;
}

describe('the scopes each app asks for', () => {
  it('the three original apps ask for exactly today’s four scopes', () => {
    expect(appsOn()).toEqual(['gmail', 'calendar', 'drive']);
    expect(scopesFor(appsOn())).toEqual(ORIGINAL_SCOPES);
    expect(ORIGINAL_SCOPES).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/drive.readonly',
    ]);
  });

  it('Docs, Sheets and Slides are off by default, and a switch turns each on alone', () => {
    expect(appsOn({ docs: true })).toEqual(['gmail', 'calendar', 'drive', 'docs']);
    expect(appsOn({ gmail: false })).toEqual(['calendar', 'drive']);
    expect(scopesFor(['docs'])).toEqual(['https://www.googleapis.com/auth/documents.readonly']);
    expect(scopesFor(['sheets'])).toEqual(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    expect(scopesFor(['slides'])).toEqual(['https://www.googleapis.com/auth/presentations.readonly']);
  });

  it('a switched-off app is not offered to Tic at all', () => {
    const secrets = fakeSecrets({ ...TODAYS_STORED_FORM });
    const names = (switches: Record<string, boolean>) => googleTools(true, { secrets, fetch: standIn().fetch }, switches as never).map((t) => t.spec.name);
    expect(names({ gmail: false })).not.toContain('gmail_search');
    expect(names({ gmail: false })).toContain('gcal_events');
    expect(names({ calendar: false })).not.toContain('gcal_add');
    expect(names({ drive: false })).not.toContain('drive_search');
    expect(names({ drive: false, docs: true })).toContain('docs_read');
  });

  it('every app records its source page on the scope table', () => {
    for (const app of Object.values(GOOGLE_APPS)) expect(app.source).toMatch(/developers\.google\.com/);
    expect(GOOGLE_APPS.gmail.googleLabel).toBe('not verified');
  });
});

describe('sign-in asks Google only for what is new', () => {
  it('a first sign-in asks for the chosen scopes with the full prompt and offline access', async () => {
    const net = standIn();
    const secrets = fakeSecrets({ 'tic-google:client-id': 'a-client-id-0123456.apps.googleusercontent.com', 'tic-google:client-secret': 'GOCSPX-abcdefghij1234' });
    const { url } = await startGoogleConnect({ fetch: net.fetch, secrets, ttlMs: 5_000 }, ['docs']);
    const p = new URL(url).searchParams;
    expect(p.get('scope')).toBe('https://www.googleapis.com/auth/documents.readonly');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('include_granted_scopes')).toBe('true');
    await finish(url, secrets, net);
    await disconnectGoogle({ fetch: net.fetch, secrets });
  });

  it('with a sign-in already there, the full prompt is left out and the refresh token is kept if Google sends none', async () => {
    const net = standIn();
    const secrets = fakeSecrets({ ...TODAYS_STORED_FORM });
    const { url } = await startGoogleConnect({ fetch: net.fetch, secrets, ttlMs: 5_000 }, ['docs']);
    const p = new URL(url).searchParams;
    expect(p.get('prompt')).toBeNull();
    expect(p.get('include_granted_scopes')).toBe('true');
    // The stand-in sends a refresh token, so this one replaces the old; the stored value is still today's.
    await finish(url, secrets, net);
    expect(secrets.data.get(ACCOUNT.refresh)).toBe(STAND_IN_REFRESH);
    expect(secrets.data.get(ACCOUNT.signedIn)).toBeTruthy();
    await disconnectGoogle({ fetch: net.fetch, secrets });
  });
});
