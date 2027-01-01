/**
 * Connect, disconnect and status for the one Microsoft 365 sign-in. A public client: the person's own app registration gives only its
 * client id, with PKCE (S256) and no client secret. `common` unless a tenant is given. The browser is the system browser; the reply comes
 * to a loopback listener on 127.0.0.1 (shared with Google: lib/oauth/loopback.ts) and the sign-in address sent is http://localhost:PORT/,
 * because Microsoft matches a localhost redirect without its port (reply-url page, 18 December 2026).
 *
 * Asking for more: a switched-on app asks for its permissions; Microsoft shows a consent page only for what is new (Microsoft's consent
 * behaviour for already-granted scopes: not verified on a real account). The tokens live only in the Keychain.
 */
import { failureWords, listenForCallback, newPkce } from '../oauth/loopback';
import { MicrosoftError, ACCOUNT, GRAPH, authorityOf, checkTenant, clientId, form, parse, resolve, send, tokenError, call, type MicrosoftDeps, type Session } from './client';
import { appsOn, scopesFor, type MicrosoftAppId } from './scopes';

export const SIGN_IN_TTL_MS = 5 * 60_000;

let pendingSignIn: { cancel: () => void } | undefined;

const listen = (state: string, ttlMs: number) =>
  listenForCallback(state, ttlMs, (code, message) => new MicrosoftError(code, message), (port) => `http://localhost:${port}/`);

/** Starts sign-in for the given apps. Returns the sign-in address; the rest happens when the reply arrives. */
export async function startMicrosoftConnect(deps: MicrosoftDeps = {}, apps: readonly MicrosoftAppId[] = appsOn()): Promise<{ url: string }> {
  const r = resolve(deps);
  const id = await clientId(r);
  const tenant = await r.secrets.get(ACCOUNT.tenant);
  const { verifier, challenge, state } = newPkce();
  // A new attempt clears the last failure: it is shown until the next start or a success.
  await r.secrets.remove(ACCOUNT.failure);
  const listener = await listen(state, r.ttlMs);
  pendingSignIn?.cancel();
  pendingSignIn = { cancel: listener.cancel };
  const url = new URL(`${authorityOf(tenant)}/authorize`);
  url.search = new URLSearchParams({
    client_id: id,
    response_type: 'code',
    redirect_uri: listener.redirect,
    response_mode: 'query',
    scope: scopesFor(apps).join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  listener.code
    .then(async (code) => {
      const { status, text } = await send(r, `${authorityOf(tenant)}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form({ grant_type: 'authorization_code', code, client_id: id, redirect_uri: listener.redirect, code_verifier: verifier, scope: scopesFor(apps).join(' ') }),
      }, true);
      const body = parse(text);
      if (status !== 200 || typeof body.access_token !== 'string') {
        const detail = typeof body.error_description === 'string' ? body.error_description : '';
        throw tokenError(status, detail);
      }
      if (typeof body.refresh_token !== 'string') throw new MicrosoftError('token', 'Microsoft did not give a long-lived sign-in. Sign in again, and allow “offline access”.');
      // The new refresh token is saved first; the old one (if any) is only replaced after that.
      await r.secrets.set(ACCOUNT.refresh, body.refresh_token);
      await r.secrets.set(ACCOUNT.signedIn, String(r.now()));
      const granted = typeof body.scope === 'string' ? body.scope.split(' ').filter(Boolean) : scopesFor(apps);
      await r.secrets.set(ACCOUNT.granted, [...new Set(granted)].join(' '));
      await r.secrets.remove(ACCOUNT.ended);
      const session: Session = { token: { value: body.access_token, expiresAt: r.now() + 60_000 } };
      const me = parse((await call(r, session, `${GRAPH}/me?$select=mail,userPrincipalName`)).text);
      const address = typeof me.mail === 'string' && me.mail ? me.mail : me.userPrincipalName;
      if (typeof address === 'string') await r.secrets.set(ACCOUNT.account, address);
      await r.secrets.remove(ACCOUNT.failure);
      listener.answer(true, 'Connected. You can close this tab and return to Codoptic.');
    })
    .catch(async (error: unknown) => {
      // Kept only while this attempt is still the current one: a cancelled attempt does not overwrite a newer one.
      if (pendingSignIn?.cancel === listener.cancel) await r.secrets.set(ACCOUNT.failure, failureWords(error, 'Microsoft 365 did not finish the sign-in. Start Connect again.'));
      listener.answer(false, 'Codoptic could not finish the sign-in. Go back to Codoptic to see why. Nothing was connected.');
    })
    .finally(() => {
      if (pendingSignIn?.cancel === listener.cancel) pendingSignIn = undefined;
    });
  return { url: url.toString() };
}

export async function saveMicrosoftClient(input: { clientId: string; tenant?: string }, deps: MicrosoftDeps = {}): Promise<void> {
  const r = resolve(deps);
  const id = input.clientId.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new MicrosoftError('input', 'That does not look like an app (client) id from Microsoft Entra (a long code with dashes).');
  const tenant = checkTenant(input.tenant ?? '');
  // A different app or tenant makes the old sign-in unusable, so it is removed.
  await r.secrets.remove(ACCOUNT.refresh);
  await r.secrets.remove(ACCOUNT.account);
  await r.secrets.remove(ACCOUNT.signedIn);
  await r.secrets.remove(ACCOUNT.granted);
  await r.secrets.set(ACCOUNT.clientId, id);
  if (tenant) await r.secrets.set(ACCOUNT.tenant, tenant);
  else await r.secrets.remove(ACCOUNT.tenant);
}

export interface MicrosoftStatus {
  configured: boolean;
  connected: boolean;
  account?: string;
  grantedScopes?: string[];
  ended?: boolean;
  signedInAt?: number;
  tenant?: string;
  /** The words of the last sign-in that failed, if none has succeeded or started since. */
  lastFailure?: string;
}

export async function microsoftStatus(deps: MicrosoftDeps = {}): Promise<MicrosoftStatus> {
  const r = resolve(deps);
  const configured = Boolean(await r.secrets.get(ACCOUNT.clientId));
  const connected = Boolean(await r.secrets.get(ACCOUNT.refresh));
  const tenant = (await r.secrets.get(ACCOUNT.tenant)) ?? undefined;
  const lastFailure = (await r.secrets.get(ACCOUNT.failure)) ?? undefined;
  if (!connected) return { configured, connected, ended: (await r.secrets.get(ACCOUNT.ended)) !== null, ...(tenant ? { tenant } : {}), ...(lastFailure ? { lastFailure } : {}) };
  const recorded = await r.secrets.get(ACCOUNT.granted);
  const account = (await r.secrets.get(ACCOUNT.account)) ?? undefined;
  const at = Number(await r.secrets.get(ACCOUNT.signedIn));
  return {
    configured,
    connected,
    grantedScopes: recorded ? recorded.split(' ').filter(Boolean) : [],
    ...(account ? { account } : {}),
    ...(Number.isFinite(at) && at > 0 ? { signedInAt: at } : {}),
    ...(tenant ? { tenant } : {}),
    ...(lastFailure ? { lastFailure } : {}),
  };
}

/** Forgets the sign-in here. Whether Microsoft offers a call that ends a public client's refresh token: not verified, so none is made. */
export async function disconnectMicrosoft(deps: MicrosoftDeps = {}): Promise<void> {
  const r = resolve(deps);
  pendingSignIn?.cancel();
  pendingSignIn = undefined;
  for (const account of [ACCOUNT.refresh, ACCOUNT.account, ACCOUNT.signedIn, ACCOUNT.granted, ACCOUNT.ended, ACCOUNT.failure]) await r.secrets.remove(account);
}

