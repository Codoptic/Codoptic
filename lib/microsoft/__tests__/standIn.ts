/**
 * A stand-in for Microsoft, for the tests only. It answers the sign-in token endpoint and Microsoft Graph from its own state, and records
 * every request. It is passed in as `fetch`; it never opens a connection. A test that gives no route for a host gets a thrown error, so a
 * call to an unexpected address fails the test. Its replies follow Graph's field names; they are not Microsoft's output.
 */
import { createHash } from 'node:crypto';

export const STAND_IN_CLIENT_ID = '11111111-2222-3333-4444-555555555555';
export const GOOD_CODE = 'good-code';

export interface Hit { url: string; method: string; headers: Record<string, string>; body: string; at: number }

/** A fault for the next matching request: a status, a wait that ends only when the caller gives up, or a reply after the write happened. */
export interface Fault {
  match: (url: string, method: string) => boolean;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** 'hang': never answers. 'after': the route runs (the write happens), then the reply is lost. */
  kind?: 'hang' | 'after';
  times?: number;
}

export interface Req { url: string; method: string; headers: Record<string, string>; body: string; json: Record<string, unknown> }
export interface Reply { status?: number; headers?: Record<string, string>; json?: unknown; text?: string; bytes?: Uint8Array }
export type Route = { match: (url: string, method: string) => boolean; handle: (req: Req) => Reply | Promise<Reply> };

export interface MicrosoftStandIn {
  fetch: typeof fetch;
  seen: Hit[];
  faults: Fault[];
  routes: Route[];
  /** The refresh token the stand-in accepts now. Set to '' to refuse all. */
  refresh: string;
  /** Count of refreshes made; each issues a new refresh token (rotation). */
  rotations: number;
  /** PKCE: the challenge the sign-in sent; the code exchange must match it. */
  challenge?: string;
  /** The tokens of the current run. */
  accessPrefix: string;
  /** The server's clock, for the fixtures. */
  now: number;
  /** Graph's in-memory state for the routes of the later points. */
  graph: Record<string, unknown>;
  /** Text the token endpoint refuses with, when set (e.g. an administrator's consent error). */
  tokenRefusal?: { status: number; error: string; description: string };
}

const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export function microsoftStandIn(start = 1_800_000_000_000): MicrosoftStandIn {
  const state: MicrosoftStandIn = {
    fetch: undefined as unknown as typeof fetch,
    seen: [],
    faults: [],
    routes: [],
    refresh: 'rt-0',
    rotations: 0,
    accessPrefix: 'at',
    now: start,
    graph: {},
    tokenRefusal: undefined,
  };
  const tokenRoute: Route = {
    match: (url, method) => method === 'POST' && url.includes('login.microsoftonline.com/') && url.endsWith('/oauth2/v2.0/token'),
    handle: ({ json }) => {
      if (state.tokenRefusal) return { status: state.tokenRefusal.status, json: { error: state.tokenRefusal.error, error_description: state.tokenRefusal.description } };
      const grant = json.grant_type;
      if (grant === 'authorization_code') {
        if (json.code !== GOOD_CODE || !state.challenge || s256(String(json.code_verifier)) !== state.challenge) return { status: 400, json: { error: 'invalid_grant', error_description: 'AADSTS70002 the code is not valid' } };
        state.refresh = `rt-${state.rotations}`;
      } else if (grant === 'refresh_token') {
        if (!state.refresh || json.refresh_token !== state.refresh) return { status: 400, json: { error: 'invalid_grant', error_description: 'AADSTS700082 the refresh token has expired' } };
        state.rotations += 1;
        state.refresh = `rt-${state.rotations}`;
      } else return { status: 400, json: { error: 'unsupported_grant_type' } };
      return { json: { token_type: 'Bearer', expires_in: 3600, access_token: `${state.accessPrefix}-${state.rotations}`, refresh_token: state.refresh, scope: String(json.scope ?? 'offline_access') } };
    },
  };
  const meRoute: Route = {
    match: (url, method) => method === 'GET' && /graph\.microsoft\.com\/v1\.0\/me(\?|$)/.test(url),
    handle: () => ({ json: { mail: 'person@example.com', userPrincipalName: 'person@example.com' } }),
  };
  state.routes = [tokenRoute, meRoute];

  state.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? 'GET').toUpperCase();
    const host = new URL(url).hostname;
    if (!host.endsWith('microsoftonline.com') && host !== 'graph.microsoft.com') throw new Error(`The stand-in has no route for ${host}`);
    const raw = typeof init.body === 'string' ? init.body : init.body instanceof Uint8Array ? Buffer.from(init.body).toString('utf8') : '';
    // Header names are kept in lower case, as HTTP compares them.
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const json = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(raw).entries());
    state.seen.push({ url, method, headers, body: raw, at: state.now });
    const fault = state.faults.find((f) => f.match(url, method) && (f.times === undefined || f.times > 0));
    if (fault) {
      if (fault.times !== undefined) fault.times -= 1;
      if (fault.kind === 'hang') return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      if (fault.kind !== 'after') return new Response(fault.body ?? '', { status: fault.status ?? 500, headers: fault.headers });
    }
    const route = state.routes.find((r) => r.match(url, method));
    if (!route) return new Response(JSON.stringify({ error: { code: 'NotFound' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    const reply = await route.handle({ url, method, headers, body: raw, json });
    if (fault?.kind === 'after') throw new Error('connection lost after the write');
    const payload = (reply.bytes ?? (reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? ''))) as BodyInit;
    return new Response(payload, { status: reply.status ?? 200, headers: { 'content-type': reply.bytes ? 'application/octet-stream' : 'application/json', ...(reply.headers ?? {}) } });
  }) as typeof fetch;
  return state;
}

/** A fake secret store, with an optional failure on set (to test that a rotated token is saved before the old is forgotten). */
export function fakeSecrets(initial: Record<string, string> = {}, failSetOf?: string) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get: async (account: string) => map.get(account) ?? null,
    set: async (account: string, value: string) => {
      if (account === failSetOf) throw new Error('keychain refused');
      map.set(account, value);
    },
    remove: async (account: string) => void map.delete(account),
  };
}
