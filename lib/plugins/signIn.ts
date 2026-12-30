import { startLoopbackAuthorization, type LoopbackAuthorization, type TokenStore } from '../code-space/runtime/mcp/oauth';
import { McpError } from '../code-space/runtime/mcp/errors';
import { personSignInKey } from '../code-space/runtime/mcp/signInKey';
import { createPinnedFetch } from '../code-space/runtime/mcp/ssrf';
import type { HttpServerSpec } from '../code-space/runtime/mcp/configFile';
import type { FetchLike } from '@modelcontextprotocol/client';

/**
 * The browser sign-in of one app, from the Plugins page. The address the person opens is returned to the caller, which shows it.
 * The result is settled once: refused, closed or timed out gives a plain line; a sign-in that comes back goes to `settle` once.
 * A sign-in in progress is kept in this process only, so a restart leaves it as 'failed' rather than waiting for ever.
 */
interface Pending {
  open: string;
  cancel: () => void;
  done: Promise<void>;
}

const pending = new Map<string, Pending>();

export function hasPendingSignIn(id: string): boolean {
  return pending.has(id);
}

export function pendingSignInAddress(id: string): string | undefined {
  return pending.get(id)?.open;
}

/** Test seam: resolves once the sign-in for this app has been settled. */
export function waitForSignIn(id: string): Promise<void> | undefined {
  return pending.get(id)?.done;
}

/** Stops a sign-in in progress (on disconnect or remove). Nothing is settled afterwards. */
export function cancelSignIn(id: string): void {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  entry.cancel();
}

export function signInSays(error: unknown, clientNeeded = 'This app needs a client id from its own page. Choose Use my own client and enter it.'): string {
  const code = error instanceof McpError ? error.code : '';
  if (code === 'mcp_oauth_denied') return 'The sign-in was refused. Press Reconnect to try again.';
  if (code === 'mcp_oauth_expired') return 'The sign-in was not finished within five minutes. Press Reconnect to try again.';
  if (code === 'mcp_oauth_client_needed') return clientNeeded;
  if (code === 'mcp_callback_port_busy') return 'Another program is using the sign-in port. Close it, then press Reconnect.';
  return 'The sign-in did not finish. Press Reconnect to try again.';
}

export type SignInOutcome = { ok: true } | { ok: false; says: string };

export interface BeginOptions {
  spec: HttpServerSpec;
  store: TokenStore;
  fetch?: FetchLike;
  ttlMs?: number;
  /** Called once with the outcome, after the callback is accepted (and the sign-in stored) or after it fails. */
  settle: (outcome: SignInOutcome) => Promise<void>;
}

export type BeginResult = { ok: true; open: string } | { ok: true; signedIn: true } | { ok: false; says: string };

/**
 * Starts the browser sign-in for a remote app, under its person-wide key. A second press while one is open returns the same address.
 * An app that is already authorised starts no browser and answers `signedIn`.
 */
export async function beginSignIn(options: BeginOptions): Promise<BeginResult> {
  const { spec, store } = options;
  const existing = pending.get(spec.name);
  if (existing) return { ok: true, open: existing.open };
  const key = personSignInKey(spec.name);
  // The address the sign-in is for, so a folder sign-in is moved over only for the same address (signInKey.ts).
  await store.update(key, { serverUrl: spec.url });
  let authorization: LoopbackAuthorization;
  try {
    authorization = await startLoopbackAuthorization({
      serverUrl: spec.url,
      store,
      key,
      fetchFn: options.fetch ?? createPinnedFetch({ loopback: spec.scope === 'user' }),
      ttlMs: options.ttlMs,
      clientId: spec.oauth?.clientId,
      callbackPort: spec.oauth?.callbackPort,
      scope: spec.oauth?.scope,
    });
  } catch (error) {
    return { ok: false, says: signInSays(error) };
  }
  if (!authorization.authorizationUrl) return { ok: true, signedIn: true };
  const name = spec.name;
  const entry: Pending = { open: authorization.authorizationUrl, cancel: authorization.cancel, done: Promise.resolve() };
  pending.set(name, entry);
  // The entry stays until the outcome is written, so the page never reads a finished sign-in as one that was interrupted.
  const finish = async (outcome: SignInOutcome): Promise<void> => {
    if (pending.get(name) !== entry) return;
    try {
      await options.settle(outcome);
    } finally {
      if (pending.get(name) === entry) pending.delete(name);
    }
  };
  entry.done = authorization.complete.then(
    () => finish({ ok: true }),
    (error: unknown) => finish({ ok: false, says: signInSays(error) }),
  ).catch(() => undefined);
  return { ok: true, open: authorization.authorizationUrl };
}
