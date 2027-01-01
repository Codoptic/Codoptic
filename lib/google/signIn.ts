/**
 * Connect, disconnect and status for the one Google sign-in. PKCE, a state value and a loopback redirect on 127.0.0.1; the listener
 * takes one callback and then closes. The refresh token and the client secret live only in the Keychain.
 *
 * Incremental consent: a switched-on app asks Google only for the scopes it adds. The consent page is opened with the scopes of the
 * switched-on apps and include_granted_scopes=true. The full consent prompt is used only when there is no sign-in yet.
 * Not verified: whether Google returns a new refresh token for added scopes without the full prompt. When it does not, the
 * existing refresh token is kept and a later call that Google refuses tells the person to sign in again.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { ACCOUNT, GoogleError, accessToken, apiJson, clientPair, form, resolve, send, tokenRequest, REVOKE_URL, type GoogleDeps, type Session } from './client';
import { appsOn, ORIGINAL_SCOPES, scopesFor, type AppId } from './scopes';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GMAIL_PROFILE = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
export const SIGN_IN_TTL_MS = 5 * 60_000;

/** Sign-in listener for the current attempt. A new Connect or a Disconnect cancels it. */
let pendingSignIn: { cancel: () => void } | undefined;

/** Waits for the one callback on 127.0.0.1. Wrong state is refused and ends the attempt; the code is never spent without it. */
function listenForCallback(state: string, ttlMs: number): Promise<{ redirect: string; code: Promise<string>; cancel: () => void }> {
  return new Promise((resolveListen, rejectListen) => {
    let resolveCode!: (code: string) => void;
    let rejectCode!: (error: Error) => void;
    const code = new Promise<string>((resolve, reject) => {
      resolveCode = resolve;
      rejectCode = reject;
    });
    code.catch(() => undefined);
    let closed = false;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/') {
        response.writeHead(404).end();
        return;
      }
      // Closes once this response is sent, so the one request gets its answer before the socket goes.
      response.once('finish', close);
      const got = url.searchParams.get('state') ?? '';
      const matches = got.length === state.length && timingSafeEqual(Buffer.from(got), Buffer.from(state));
      if (!matches) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('The sign-in response does not match. Start Connect again in Codoptic.');
        rejectCode(new GoogleError('state', 'The sign-in response did not match the request. Start Connect again.'));
        return;
      }
      if (url.searchParams.get('error')) {
        response.writeHead(200, { 'content-type': 'text/plain' }).end('Google did not grant access. You can close this tab.');
        rejectCode(new GoogleError('denied', 'Google did not grant access.'));
        return;
      }
      const received = url.searchParams.get('code');
      if (!received) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('The sign-in response is incomplete.');
        rejectCode(new GoogleError('state', 'The sign-in response was incomplete. Start Connect again.'));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/plain' }).end('Connected. You can close this tab and return to Codoptic.');
      resolveCode(received);
    });
    const timer = setTimeout(() => {
      rejectCode(new GoogleError('timeout', 'Sign-in timed out. Start Connect again.'));
      close();
      server.closeAllConnections?.();
    }, ttlMs);
    timer.unref();
    // Stops accepting. The answer already being sent is left to finish.
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      server.close();
    }
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolveListen({ redirect: `http://127.0.0.1:${port}/`, code, cancel: () => { rejectCode(new GoogleError('timeout', 'Sign-in was cancelled.')); close(); } });
    });
  });
}

/** Starts sign-in for the given apps (default: the original three). Returns the consent address; the rest happens when the callback arrives. */
export async function startGoogleConnect(deps: GoogleDeps = {}, apps: readonly AppId[] = appsOn()): Promise<{ url: string }> {
  const r = resolve(deps);
  const client = await clientPair(r);
  const hadSignIn = Boolean(await r.secrets.get(ACCOUNT.refresh));
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  const listener = await listenForCallback(state, r.ttlMs);
  pendingSignIn?.cancel();
  pendingSignIn = { cancel: listener.cancel };
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: listener.redirect,
    response_type: 'code',
    scope: scopesFor(apps).join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    include_granted_scopes: 'true',
    // The full prompt only when there is no sign-in yet. Otherwise Google asks only for the scopes that are new.
    ...(hadSignIn ? {} : { prompt: 'consent' }),
  }).toString();
  listener.code
    .then(async (code) => {
      const exchanged = await tokenRequest(r, {
        grant_type: 'authorization_code',
        code,
        client_id: client.id,
        client_secret: client.secret,
        code_verifier: verifier,
        redirect_uri: listener.redirect,
      });
      if (exchanged.status !== 200 || typeof exchanged.body.access_token !== 'string') throw new GoogleError('token', 'Google did not finish the sign-in. Start Connect again.');
      const existing = await r.secrets.get(ACCOUNT.refresh);
      const refresh = typeof exchanged.body.refresh_token === 'string' ? exchanged.body.refresh_token : existing;
      if (!refresh) throw new GoogleError('token', 'Google did not give a long-lived sign-in. Remove Codoptic from your Google account permissions, then connect again.');
      await r.secrets.set(ACCOUNT.refresh, refresh);
      await r.secrets.set(ACCOUNT.signedIn, String(r.now()));
      // Google lists every scope it granted, including those from before this sign-in. Without a list, the record is what was asked for.
      const before = (await r.secrets.get(ACCOUNT.granted))?.split(' ').filter(Boolean) ?? (hadSignIn ? [...ORIGINAL_SCOPES] : []);
      const granted = typeof exchanged.body.scope === 'string' ? exchanged.body.scope.split(' ').filter(Boolean) : [...new Set([...before, ...scopesFor(apps)])];
      await r.secrets.set(ACCOUNT.granted, granted.join(' '));
      await r.secrets.remove(ACCOUNT.ended);
      const session: Session = { token: { value: exchanged.body.access_token, expiresAt: r.now() + 60_000 } };
      const profile = await apiJson(r, session, 'GET', GMAIL_PROFILE);
      if (typeof profile.emailAddress === 'string') await r.secrets.set(ACCOUNT.email, profile.emailAddress);
    })
    .catch(() => undefined)
    .finally(() => {
      if (pendingSignIn?.cancel === listener.cancel) pendingSignIn = undefined;
    });
  return { url: url.toString() };
}

export async function saveGoogleClient(input: { clientId: string; clientSecret: string }, deps: GoogleDeps = {}): Promise<void> {
  const r = resolve(deps);
  const id = input.clientId.trim();
  const secret = input.clientSecret.trim();
  if (!/^[A-Za-z0-9_.-]{10,200}\.apps\.googleusercontent\.com$/.test(id)) throw new GoogleError('input', 'That does not look like a client id from Google Cloud (it ends in .apps.googleusercontent.com).');
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(secret)) throw new GoogleError('input', 'That does not look like a client secret from Google Cloud.');
  // A new client makes the old sign-in unusable, so it is removed.
  await r.secrets.remove(ACCOUNT.refresh);
  await r.secrets.remove(ACCOUNT.email);
  await r.secrets.remove(ACCOUNT.signedIn);
  await r.secrets.remove(ACCOUNT.granted);
  await r.secrets.set(ACCOUNT.clientId, id);
  await r.secrets.set(ACCOUNT.clientSecret, secret);
}

/** Saves the sign-in client from the env file when none is saved yet. It only saves the client; signing in stays with the person. */
export async function adoptEnvGoogleClient(deps: GoogleDeps = {}): Promise<boolean> {
  const clientId = process.env.TIC_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.TIC_GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || (await googleStatus(deps)).configured) return false;
  await saveGoogleClient({ clientId, clientSecret }, deps);
  return true;
}

export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  email?: string;
  /** The scopes Google granted in this sign-in (the original three when the record was not kept). */
  grantedScopes?: string[];
  /** True when Google ended or revoked the last sign-in, and the person has not connected again since. */
  ended?: boolean;
  /** When the sign-in was made, if it was recorded (today's sign-ins were not dated). */
  signedInAt?: number;
  /** True when the sign-in is seven days old or more: Google ends a sign-in in Testing status after seven days. */
  mayEnd?: boolean;
}

export async function googleStatus(deps: GoogleDeps = {}): Promise<GoogleStatus> {
  const r = resolve(deps);
  const configured = Boolean((await r.secrets.get(ACCOUNT.clientId)) && (await r.secrets.get(ACCOUNT.clientSecret)));
  const connected = Boolean(await r.secrets.get(ACCOUNT.refresh));
  if (!connected) return { configured, connected, ended: (await r.secrets.get(ACCOUNT.ended)) !== null };
  const recorded = await r.secrets.get(ACCOUNT.granted);
  const grantedScopes = recorded ? recorded.split(' ').filter(Boolean) : [...ORIGINAL_SCOPES];
  const email = (await r.secrets.get(ACCOUNT.email)) ?? undefined;
  const at = Number(await r.secrets.get(ACCOUNT.signedIn));
  const signedInAt = Number.isFinite(at) && at > 0 ? at : undefined;
  const mayEnd = signedInAt !== undefined ? r.now() - signedInAt >= 7 * 86_400_000 : undefined;
  return { configured, connected, grantedScopes, ...(email ? { email } : {}), ...(signedInAt !== undefined ? { signedInAt, mayEnd } : {}) };
}

/** Revokes the sign-in at Google, then deletes it here either way. `revoked` is false when Google did not confirm. */
export async function disconnectGoogle(deps: GoogleDeps = {}): Promise<{ revoked: boolean }> {
  const r = resolve(deps);
  pendingSignIn?.cancel();
  pendingSignIn = undefined;
  const refresh = await r.secrets.get(ACCOUNT.refresh);
  let revoked = false;
  if (refresh) {
    try {
      const { status } = await send(r, REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: refresh }) });
      revoked = status >= 200 && status < 300;
    } catch {
      revoked = false;
    }
  }
  await r.secrets.remove(ACCOUNT.refresh);
  await r.secrets.remove(ACCOUNT.email);
  await r.secrets.remove(ACCOUNT.signedIn);
  await r.secrets.remove(ACCOUNT.granted);
  await r.secrets.remove(ACCOUNT.ended);
  return { revoked };
}


/**
 * Asks Google whether the sign-in still works, by refreshing its token. Nothing is changed at Google. `reachable` is false when the
 * connection failed or timed out; `ended` is true when Google has ended or revoked the sign-in.
 */
export async function checkGoogle(deps: GoogleDeps = {}): Promise<{ reachable: boolean; ended: boolean }> {
  const r = resolve(deps);
  try {
    await accessToken(r, {}, true);
    return { reachable: true, ended: false };
  } catch (error) {
    if (error instanceof GoogleError && (error.code === 'revoked' || error.code === 'not_connected')) return { reachable: true, ended: true };
    return { reachable: false, ended: false };
  }
}
