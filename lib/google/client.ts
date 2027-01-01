/**
 * The one client for Google's APIs, used by Tic and (later) the coding agent. It keeps the sign-in in the macOS Keychain under the
 * same account names as before the move, so a sign-in made by today's Tic code is read back unchanged (tests: stored-form.test.ts).
 *
 * A Google refusal is turned into a short sentence. No request body, token or Google error text reaches the person or the model.
 * Every call has a time limit. A call that fails after Google may have acted is never repeated, so a send is never sent twice.
 */
import { SecretKeychain } from '../code-space/runtime/mcp/keychain';
import type { SecretStore } from '../oauth/secrets';
import { appForUrl, GOOGLE_APPS } from './scopes';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/** Google's Testing status ends a sign-in after seven days (developers.google.com/identity/protocols/oauth2, checked 1 January 2027; the owner's copy is the test). */
export const TESTING_SIGN_IN_DAYS = 7;
/** How long one Google call may take before Codoptic stops waiting. Not a retry: the person asks again. */
export const CALL_TIMEOUT_MS = 30_000;

/** The Keychain accounts. These names and their string values are the stored form of today's Tic sign-in. Do not rename them. */
export const ACCOUNT = {
  clientId: 'tic-google:client-id',
  clientSecret: 'tic-google:client-secret',
  refresh: 'tic-google:refresh-token',
  email: 'tic-google:email',
  /** When the sign-in was made (ms since epoch). Added after today's code; a sign-in without it is simply not dated. */
  signedIn: 'tic-google:signed-in-at',
  /** The scopes Google granted in the current sign-in, space-separated. Without it, the three original scopes are taken as granted. */
  granted: 'tic-google:granted-scopes',
  /** Set when Google ended or revoked the sign-in, until the person connects again or disconnects. */
  ended: 'tic-google:ended-by-google',
  /** The words of the last sign-in that failed, until the next start or a success. Codoptic's own sentence, never Google's text. */
  failure: 'tic-google:last-failure',
} as const;

export class GoogleError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'GoogleError';
  }
}

/** The Keychain in production; a fake in tests. Same three calls as SecretKeychain. */
export type GoogleSecrets = SecretStore;

export interface GoogleDeps {
  fetch?: typeof fetch;
  secrets?: GoogleSecrets;
  now?: () => number;
  /** How long the sign-in listener waits for the callback. */
  ttlMs?: number;
  /** How long one call may take. Tests shorten it. */
  timeoutMs?: number;
}

export interface Resolved {
  fetch: typeof fetch;
  secrets: GoogleSecrets;
  now: () => number;
  ttlMs: number;
  timeoutMs: number;
}

/** A session for one run: the access token is kept in memory only. */
export interface Session {
  token?: { value: string; expiresAt: number };
}

export const resolve = (deps: GoogleDeps): Resolved => ({
  fetch: deps.fetch ?? fetch,
  secrets: deps.secrets ?? new SecretKeychain(),
  now: deps.now ?? Date.now,
  ttlMs: deps.ttlMs ?? 5 * 60_000,
  timeoutMs: deps.timeoutMs ?? CALL_TIMEOUT_MS,
});

/** Where the person looks to learn whether a change went through, by the address it was sent to. */
function placeToCheck(url: string): string {
  if (url.includes('gmail.googleapis.com')) return 'Gmail’s Sent';
  if (url.includes('calendar.googleapis.com') || url.includes('/calendar/')) return 'the calendar';
  return 'Drive';
}

/**
 * A change (POST, PUT, DELETE) that timed out, was cut off or came back 5xx may have been done: the person is told to look before they
 * ask again, and the tool result tells the model not to repeat it (a second mail or event is worse than a missing one).
 */
export function unknownOutcome(url: string): GoogleError {
  return new GoogleError('unknown', `It is not known whether Google did this. Look in ${placeToCheck(url)} before you ask again. Do not send it again in this run.`);
}

export async function send(r: Resolved, url: string, init: RequestInit): Promise<{ status: number; text: string }> {
  let res: Response;
  const method = (init.method ?? 'GET').toUpperCase();
  try {
    res = await r.fetch(url, { ...init, signal: AbortSignal.timeout(r.timeoutMs) });
  } catch {
    if (method !== 'GET') throw unknownOutcome(url);
    throw new GoogleError('network', 'Codoptic could not reach Google. Check the connection and try again.');
  }
  return { status: res.status, text: await res.text().catch(() => '') };
}

export function parse(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

export async function tokenRequest(r: Resolved, fields: Record<string, string>) {
  const { status, text } = await send(r, TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form(fields) });
  return { status, body: parse(text) };
}

export async function clientPair(r: Resolved): Promise<{ id: string; secret: string }> {
  const id = await r.secrets.get(ACCOUNT.clientId);
  const secret = await r.secrets.get(ACCOUNT.clientSecret);
  if (!id || !secret) throw new GoogleError('not_configured', 'Add the Google client id and secret on the Plugins page, in the Google card, first.');
  return { id, secret };
}

/** The access token for this run. Refreshes from the stored refresh token when it is missing or past its life. */
export async function accessToken(r: Resolved, session: Session, force = false): Promise<string> {
  if (!force && session.token && session.token.expiresAt > r.now()) return session.token.value;
  const refresh = await r.secrets.get(ACCOUNT.refresh);
  if (!refresh) throw new GoogleError('not_connected', NOT_CONNECTED);
  const client = await clientPair(r);
  const { status, body } = await tokenRequest(r, { grant_type: 'refresh_token', refresh_token: refresh, client_id: client.id, client_secret: client.secret });
  if (status === 200 && typeof body.access_token === 'string') {
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    session.token = { value: body.access_token, expiresAt: r.now() + Math.max(0, seconds - 60) * 1000 };
    return body.access_token;
  }
  // invalid_grant covers a revoked sign-in and one that Google ended (Testing status: seven days). Both need a new sign-in.
  if (body.error === 'invalid_grant') {
    session.token = undefined;
    await r.secrets.remove(ACCOUNT.refresh);
    await r.secrets.set(ACCOUNT.ended, String(r.now()));
    throw new GoogleError('revoked', REVOKED);
  }
  if (body.error === 'invalid_client') throw new GoogleError('token', 'Google did not accept the client id or secret. Check them on the Plugins page, in the Google card.');
  throw new GoogleError('token', `Google did not refresh the sign-in (HTTP ${status}). Try again, or reconnect Google.`);
}

export const NOT_CONNECTED = 'Google is not connected. Connect it on the Plugins page.';
export const REVOKED = 'Google no longer accepts Codoptic’s sign-in. Reconnect Google on the Plugins page.';

/** A refusal names the app whose switch covers the address, so the person knows what to turn on and then sign in again for. */
export function apiMessage(status: number, url?: string): string {
  if (status === 403) {
    const app = url ? appForUrl(url) : undefined;
    if (app) return `Google refused ${GOOGLE_APPS[app].label}. Turn ${GOOGLE_APPS[app].label} on in the Google card, then sign in again.`;
    return 'Google refused that. The connection may lack this permission: turn the app on in the Google card, then sign in again.';
  }
  if (status === 404) return 'Google could not find that item.';
  if (status === 429) return 'Google is busy. Try again in a minute.';
  return `Google could not do that (HTTP ${status}).`;
}

/** One call to a Google API with the access token. A 401 refreshes the token once; the body is returned as text. */
export async function api(r: Resolved, session: Session, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, json?: unknown, retried = false): Promise<string> {
  const token = await accessToken(r, session, retried);
  const { status, text } = await send(r, url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(json === undefined ? {} : { 'content-type': 'application/json' }) },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  if (status === 401 && !retried) return api(r, session, method, url, json, true);
  if (status >= 200 && status < 300) return text;
  if (status >= 500 && method !== 'GET') throw unknownOutcome(url);
  throw new GoogleError('google', apiMessage(status, url));
}

export const apiJson = async (r: Resolved, session: Session, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, json?: unknown) => parse(await api(r, session, method, url, json));
