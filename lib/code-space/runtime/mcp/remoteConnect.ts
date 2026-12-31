import { isMcpServerApproved } from '../workspaceTrust';
import { mcpServerFingerprint } from '../mcpApproval';
import { loadMcpServers } from './configFile';
import { createPinnedFetch } from './ssrf';
import { defaultTokenStore, startLoopbackAuthorization, TokenStore, tokenKey, unionScopes, type LoopbackAuthorization } from './oauth';
import { signInKeyFor } from './signInKey';
import { signOutOfServer, type SignOutResult } from './oauthSignOut';
import type { FetchLike } from '@modelcontextprotocol/client';

// Starts the browser authorisation for a remote MCP server that the user has already approved (MCP audit F12, F14, F24).
// It opens nothing itself: it returns the address the user's browser should open. The token it stores is read by the
// next session for the same root and server name. A server that is not approved, not remote, or not in the
// configuration is refused before any listener starts.

export type RemoteConnectResult =
  | { ok: true; authorizationUrl: string; alreadyAuthorized: boolean }
  | { ok: false; reason: 'unknown_server' | 'not_remote' | 'not_approved' | 'disabled' | 'failed'; message: string };

/** One pending authorisation per root and server. A new request replaces the old one, which is cancelled. */
const pending = new Map<string, LoopbackAuthorization>();

export interface RemoteConnectOptions {
  root: string;
  serverName: string;
  userFile?: string;
  store?: TokenStore;
  fetchFn?: FetchLike;
  now?: () => number;
  ttlMs?: number;
}

export async function startRemoteConnect(options: RemoteConnectOptions): Promise<RemoteConnectResult> {
  const { servers } = await loadMcpServers(options.root, options.userFile);
  const spec = servers.find((server) => server.name === options.serverName);
  if (!spec) return { ok: false, reason: 'unknown_server', message: 'No MCP server with that name is configured for this project.' };
  if (spec.transport !== 'http') return { ok: false, reason: 'not_remote', message: 'Only a remote server uses a browser authorisation.' };
  if (spec.disabled) return { ok: false, reason: 'disabled', message: 'Turn this server on before signing in to it.' };
  if (!(await isMcpServerApproved(options.root, spec.name, mcpServerFingerprint(spec), spec.scope))) {
    return { ok: false, reason: 'not_approved', message: 'Approve this server in the configuration card before connecting it.' };
  }

  const store = options.store ?? defaultTokenStore();
  const key = await signInKeyFor(store, options.root, spec);
  pending.get(key)?.cancel();
  pending.delete(key);
  try {
    // The scope asked for is the configured one plus any a 403 asked for since the last sign-in.
    const asked = (await store.read(key)).askedScope;
    // The address the sign-in is for: a folder sign-in is moved over only for the same address (signInKey.ts).
    await store.update(key, { serverUrl: spec.url });
    const authorization = await startLoopbackAuthorization({
      serverUrl: spec.url,
      store,
      key,
      fetchFn: options.fetchFn ?? createPinnedFetch({ loopback: spec.scope === 'user' }),
      now: options.now,
      ttlMs: options.ttlMs,
      clientId: spec.oauth?.clientId,
      callbackPort: spec.oauth?.callbackPort,
      scope: unionScopes(spec.oauth?.scope, asked),
    });
    if (!authorization.authorizationUrl) {
      return { ok: true, authorizationUrl: '', alreadyAuthorized: true };
    }
    pending.set(key, authorization);
    // The outcome is read by the next session, so a timeout or a refused callback is only forgotten here.
    authorization.complete.then(
      () => pending.delete(key),
      () => pending.delete(key),
    );
    return { ok: true, authorizationUrl: authorization.authorizationUrl, alreadyAuthorized: false };
  } catch (error) {
    return { ok: false, reason: 'failed', message: error instanceof Error ? error.message.slice(0, 200) : 'The authorisation could not start.' };
  }
}

export type RemoteSignOutResult =
  | ({ ok: true } & SignOutResult)
  | { ok: false; reason: 'unknown_server' | 'not_remote'; message: string };

/**
 * Signs out of a remote server: any pending sign-in is cancelled, the tokens are revoked where the server publishes a way, and
 * the stored sign-in is removed. A server that has left the configuration still loses its stored sign-in, with no revoke.
 */
export async function signOutRemote(options: { root: string; serverName: string; userFile?: string; store?: TokenStore; fetchFn?: FetchLike }): Promise<RemoteSignOutResult> {
  const store = options.store ?? defaultTokenStore();
  const { servers } = await loadMcpServers(options.root, options.userFile);
  const spec = servers.find((server) => server.name === options.serverName);
  const key = spec ? await signInKeyFor(store, options.root, spec) : tokenKey(options.root, options.serverName);
  pending.get(key)?.cancel();
  pending.delete(key);
  if (!spec) {
    await store.clear(key);
    return { ok: false, reason: 'unknown_server', message: 'That server is no longer configured. Its stored sign-in was removed here; nothing was revoked at the server.' };
  }
  if (spec.transport !== 'http') return { ok: false, reason: 'not_remote', message: 'Only a remote server has a sign-in.' };
  const result = await signOutOfServer({ serverUrl: spec.url, store, key, fetchFn: options.fetchFn ?? createPinnedFetch({ loopback: spec.scope === 'user' }) });
  return { ok: true, ...result };
}

/** Test seam: the number of authorisations still waiting for their callback. */
export function pendingRemoteConnects(): number {
  return pending.size;
}
