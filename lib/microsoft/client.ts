/**
 * The client for Microsoft Graph, used by Tic and (later) the coding agent. The sign-in is kept in the macOS Keychain under its own
 * account names (ACCOUNT). Nothing is sent to a Microsoft host from this module unless a caller passes it a real fetch: tests pass a
 * stand-in (lib/microsoft/__tests__/standIn.ts).
 *
 * A refusal is turned into a short sentence. No request body, token or Microsoft error text reaches the person or the model.
 * Every call has a time limit. A change that fails after Microsoft may have acted is never repeated: its words say it may have gone.
 */
import type { SecretStore } from '../oauth/secrets';
import { SecretKeychain } from '../code-space/runtime/mcp/keychain';

export const GRAPH = 'https://graph.microsoft.com/v1.0';
export const CALL_TIMEOUT_MS = 30_000;
/** A throttled read is waited for within this much; a longer wait is said to the person, not slept through. */
export const MAX_WAIT_MS = 10_000;

/** The Keychain accounts for the Microsoft sign-in. Kept apart from Google's accounts. */
export const ACCOUNT = {
  clientId: 'ms-365:client-id',
  tenant: 'ms-365:tenant',
  refresh: 'ms-365:refresh-token',
  account: 'ms-365:account',
  granted: 'ms-365:granted-scopes',
  signedIn: 'ms-365:signed-in-at',
  ended: 'ms-365:ended-by-microsoft',
  /** The words of the last sign-in that failed, until the next start or a success. Codoptic's own sentence, never Microsoft's text. */
  failure: 'ms-365:last-failure',
} as const;

export class MicrosoftError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MicrosoftError';
  }
}

export interface MicrosoftDeps {
  fetch?: typeof fetch;
  secrets?: SecretStore;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
  /** How long to wait for a throttled read (tests shorten it). */
  maxWaitMs?: number;
  /** Waiting, so a test does not sleep. */
  wait?: (ms: number) => Promise<void>;
}

export interface Resolved {
  fetch: typeof fetch;
  secrets: SecretStore;
  now: () => number;
  ttlMs: number;
  timeoutMs: number;
  maxWaitMs: number;
  wait: (ms: number) => Promise<void>;
}

export interface Session {
  token?: { value: string; expiresAt: number };
}

export const resolve = (deps: MicrosoftDeps): Resolved => ({
  fetch: deps.fetch ?? fetch,
  secrets: deps.secrets ?? new SecretKeychain(),
  now: deps.now ?? Date.now,
  ttlMs: deps.ttlMs ?? 5 * 60_000,
  timeoutMs: deps.timeoutMs ?? CALL_TIMEOUT_MS,
  maxWaitMs: deps.maxWaitMs ?? MAX_WAIT_MS,
  wait: deps.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
});

/**
 * The scopes a refresh asks for: the ones granted at sign-in (recorded by signIn.ts), plus offline_access so a new refresh token is
 * given. A refresh that names no Graph scope gets a token for Graph's defaults only, so the granted list is sent. The OpenID scopes
 * are left out: Graph does not need them. Source: Microsoft identity platform, scopes and permissions, updated 5 December 2026
 * (read 1 January 2027). The refresh-tokens page (updated 10 December 2026) does not state this rule.
 */
export async function refreshScope(r: Resolved): Promise<string> {
  const granted = (await r.secrets.get(ACCOUNT.granted))?.split(' ').filter(Boolean) ?? [];
  const graph = granted.filter((scope) => !['openid', 'profile', 'email', 'offline_access'].includes(scope));
  return [...new Set([...graph, 'offline_access'])].join(' ');
}

/** Where the person looks to learn whether a change went through. */
export function placeToCheck(url: string): string {
  // Teams messages are posted under /chats or /channels, so they are tested first: their addresses also end in /messages.
  if (url.includes('/chats/') || url.includes('/channels/')) return 'Teams';
  if (url.includes('/sendMail')) return 'Outlook’s Sent Items';
  if (url.includes('/events')) return 'the Outlook calendar';
  // A saved draft or a reply draft is created under /messages (Graph: messages and createReply), and is never sent by that call.
  if (url.includes('/messages') || url.includes('/createReply')) return 'Outlook’s Drafts';
  return 'OneDrive';
}

/** A change that timed out, was cut off or came back 5xx may have been done. The person looks first; the model is told not to repeat it. */
export function unknownOutcome(url: string): MicrosoftError {
  return new MicrosoftError('unknown', `It is not known whether Microsoft did this. It may have been done. Look in ${placeToCheck(url)} before you ask again. Do not send it again in this run.`);
}

/**
 * Sends one request. A read that times out or fails to connect is reported; a change that may have gone is reported as unknown.
 * `changesNothing` is for a token request: nothing the person can see is changed by it, so a failure is only "could not reach".
 */
export async function send(r: Resolved, url: string, init: RequestInit, changesNothing = false): Promise<{ status: number; headers: Headers; text: string }> {
  const method = (init.method ?? 'GET').toUpperCase();
  let res: Response;
  try {
    res = await r.fetch(url, { ...init, signal: AbortSignal.timeout(r.timeoutMs) });
  } catch {
    if (method !== 'GET' && !changesNothing) throw unknownOutcome(url);
    throw new MicrosoftError('network', 'Codoptic could not reach Microsoft. Check the connection and try again.');
  }
  return { status: res.status, headers: res.headers, text: await res.text().catch(() => '') };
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

/** The sign-in address for a tenant: common (work and personal accounts) unless a tenant was given. */
export function authorityOf(tenant: string | null | undefined): string {
  return `https://login.microsoftonline.com/${tenant && tenant.trim() ? tenant.trim() : 'common'}/oauth2/v2.0`;
}

/** A tenant is a GUID or a domain name, or nothing (common). Anything else is refused before it reaches an address. */
export function checkTenant(value: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v)) return v;
  throw new MicrosoftError('input', 'That does not look like a tenant id or domain. Leave it empty for work and personal accounts.');
}

export async function clientId(r: Resolved): Promise<string> {
  const id = await r.secrets.get(ACCOUNT.clientId);
  if (!id) throw new MicrosoftError('not_configured', 'Add the Microsoft app (client) id in Codoptic’s settings first.');
  return id;
}

/**
 * The access token for this run. Refreshes when missing or past its life. Microsoft may return a new refresh token with each refresh:
 * the new one is saved before the old one is left behind, so a failed save keeps the old sign-in.
 */
export async function accessToken(r: Resolved, session: Session, force = false): Promise<string> {
  if (!force && session.token && session.token.expiresAt > r.now()) return session.token.value;
  const refresh = await r.secrets.get(ACCOUNT.refresh);
  if (!refresh) throw new MicrosoftError('not_connected', NOT_CONNECTED);
  const id = await clientId(r);
  const tenant = await r.secrets.get(ACCOUNT.tenant);
  const { status, text } = await send(r, `${authorityOf(tenant)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: id, scope: await refreshScope(r) }),
  }, true);
  const body = parse(text);
  if (status === 200 && typeof body.access_token === 'string') {
    if (typeof body.refresh_token === 'string' && body.refresh_token !== refresh) await r.secrets.set(ACCOUNT.refresh, body.refresh_token);
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    session.token = { value: body.access_token, expiresAt: r.now() + Math.max(0, seconds - 60) * 1000 };
    return body.access_token;
  }
  const detail = typeof body.error_description === 'string' ? body.error_description : '';
  // Only an expired or revoked refresh token ends the sign-in (Microsoft: typically valid for 90 days). Any other refusal keeps it.
  if (/AADSTS(700082|50173|70008)/.test(detail) || (body.error === 'invalid_grant' && /expired|revoked/i.test(detail))) {
    session.token = undefined;
    await r.secrets.remove(ACCOUNT.refresh);
    await r.secrets.set(ACCOUNT.ended, String(r.now()));
    throw new MicrosoftError('revoked', REVOKED);
  }
  throw tokenError(status, detail);
}

/** Microsoft’s token errors in words. The codes are Microsoft's; the sentences are Codoptic's. Codes marked in signIn.ts are not verified. */
export function tokenError(status: number, detail: string): MicrosoftError {
  if (/AADSTS50011/.test(detail)) return new MicrosoftError('redirect', 'Microsoft does not accept Codoptic’s sign-in address. In the Microsoft app, add http://localhost as a “Mobile and desktop applications” redirect address.');
  if (/AADSTS65001|AADSTS65004|needs admin|admin consent|administrator|consent/i.test(detail)) return new MicrosoftError('admin', 'Your work account needs an administrator to allow this. Ask your Microsoft 365 administrator, or turn the app off.');
  if (/AADSTS50020|AADSTS50194|tenant/i.test(detail)) return new MicrosoftError('tenant', 'This account is not in the tenant you gave. Check the tenant id, or leave it empty for work and personal accounts.');
  if (/AADSTS50133|clock|lifetime/i.test(detail)) return new MicrosoftError('clock', 'This Mac’s clock is wrong. Set the date and time to automatic, then try again.');
  if (/AADSTS7000215|invalid_client/i.test(detail)) return new MicrosoftError('token', 'Microsoft did not accept the app (client) id. Check it in Codoptic’s settings.');
  return new MicrosoftError('token', `Microsoft did not refresh the sign-in (HTTP ${status}). Try again, or sign in to Microsoft again.`);
}

export const NOT_CONNECTED = 'Microsoft 365 is not connected. Connect it in Codoptic’s settings.';
export const REVOKED = 'Microsoft no longer accepts Codoptic’s sign-in. Sign in to Microsoft 365 again in Codoptic’s settings.';

/** A refusal names the app whose switch covers it, so the person knows what to turn on. */
export function apiMessage(status: number, label?: string): string {
  if (status === 403) return `Microsoft refused ${label ?? 'that'}. Turn the app on in the Microsoft 365 card, then sign in again.`;
  if (status === 404) return 'Microsoft could not find that item.';
  if (status === 412) return 'That file changed since you last looked, so it was not overwritten. Read it again before you change it.';
  if (status === 409) return 'An item with that name already exists. Nothing was changed.';
  if (status === 429) return 'Microsoft is busy. Try again in a minute.';
  return `Microsoft could not do that (HTTP ${status}).`;
}

/** Seconds from a Retry-After header (seconds form only; a date form is read as no wait). */
export function retryAfterMs(value: string | null): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 0;
}

/** How many times a throttled read is waited for, whatever the server says. */
export const MAX_WAITS = 3;
export interface WaitBudget { count: number; ms: number }

export interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  json?: unknown;
  /** Extra headers, e.g. If-Match for a file, Prefer for a time zone, ConsistencyLevel for search. */
  headers?: Record<string, string>;
  /** Raw body (file bytes) instead of json. */
  raw?: Uint8Array | string;
  /** Word for the app's switch, in the refusal. */
  label?: string;
  /** A 412 or 409 is returned to the caller instead of thrown. */
  allow?: number[];
}

/** One call to Graph with the access token. A 401 refreshes once. A throttled read is waited for within reason, then said. */
export async function call(r: Resolved, session: Session, url: string, options: CallOptions = {}, retried = false, waited: WaitBudget = { count: 0, ms: 0 }): Promise<{ status: number; headers: Headers; text: string }> {
  const method = options.method ?? 'GET';
  const token = await accessToken(r, session, retried);
  // A raw body is text or file bytes; both are valid fetch bodies.
  const body = (options.raw ?? (options.json === undefined ? undefined : JSON.stringify(options.json))) as BodyInit | undefined;
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(options.headers ?? {}) };
  if (options.json !== undefined) headers['content-type'] = 'application/json';
  const response = await send(r, url, { method, headers, body });
  if (response.status === 401 && !retried) return call(r, session, url, options, true, waited);
  if (response.status >= 200 && response.status < 300) return response;
  if (options.allow?.includes(response.status)) return response;
  if (response.status === 429 && method === 'GET') {
    const wait = retryAfterMs(response.headers.get('retry-after'));
    // At most MAX_WAITS waits, and all of them together within maxWaitMs. A server that keeps answering busy gets the busy sentence.
    if (waited.count < MAX_WAITS && waited.ms + wait <= r.maxWaitMs) {
      waited.count += 1;
      waited.ms += wait;
      await r.wait(wait);
      return call(r, session, url, options, retried, waited);
    }
    throw new MicrosoftError('busy', `Microsoft is busy. Try again in ${Math.ceil(wait / 1000)} seconds.`);
  }
  if (response.status >= 500 && method !== 'GET') throw unknownOutcome(url);
  throw new MicrosoftError('microsoft', apiMessage(response.status, options.label));
}

export async function callJson(r: Resolved, session: Session, url: string, options: CallOptions = {}): Promise<Record<string, unknown>> {
  return parse((await call(r, session, url, options)).text);
}

/** Pages through an @odata.nextLink list, up to a fixed number of pages. Says whether there were more. */
export async function pages(r: Resolved, session: Session, url: string, headers: Record<string, string>, max: number): Promise<{ items: Array<Record<string, unknown>>; more: boolean }> {
  const items: Array<Record<string, unknown>> = [];
  let next: string | undefined = url;
  for (let i = 0; next && i < max; i++) {
    const page = await callJson(r, session, next, { headers });
    if (Array.isArray(page.value)) items.push(...(page.value as Array<Record<string, unknown>>));
    // Only a next link on Graph's own address is followed: a page of data must never send the token anywhere else.
    const link = typeof page['@odata.nextLink'] === 'string' ? (page['@odata.nextLink'] as string) : undefined;
    next = link && link.startsWith(`${GRAPH}/`) ? link : undefined;
  }
  return { items, more: Boolean(next) };
}

/** The bytes of one item (a Word, Excel, PowerPoint or PDF file). The token is sent to Graph only; a redirect to a download address carries none. */
export async function download(r: Resolved, session: Session, url: string, retried = false): Promise<Buffer> {
  const token = await accessToken(r, session, retried);
  let res: Response;
  try {
    res = await r.fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(r.timeoutMs) });
  } catch {
    throw new MicrosoftError('network', 'Codoptic could not reach Microsoft. Check the connection and try again.');
  }
  if (res.status === 401 && !retried) return download(r, session, url, true);
  if (res.status === 429) {
    const wait = retryAfterMs(res.headers.get('retry-after'));
    if (wait <= r.maxWaitMs && !retried) {
      await r.wait(wait);
      return download(r, session, url, true);
    }
    throw new MicrosoftError('busy', `Microsoft is busy. Try again in ${Math.ceil(wait / 1000)} seconds.`);
  }
  if (!res.ok) throw new MicrosoftError('microsoft', apiMessage(res.status));
  return Buffer.from(await res.arrayBuffer());
}

/** A Graph id the app sends in an address: letters, digits and the few marks Microsoft uses (Teams ids contain : and @). */
export function safeId(value: string, what: string): string {
  if (!/^[A-Za-z0-9:@._=+\-!,]{1,300}$/.test(value)) throw new MicrosoftError('input', `That is not a ${what}.`);
  return encodeURIComponent(value);
}
