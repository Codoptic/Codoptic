import { isMcpServerApproved } from '../workspaceTrust';
import { mcpServerFingerprint } from '../mcpApproval';
import { loadMcpServers } from './configFile';
import { createPinnedFetch } from './ssrf';
import { mcpTokenStorePath, startLoopbackAuthorization, TokenStore, tokenKey, type LoopbackAuthorization } from './oauth';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

// Starts the browser authorisation for a remote MCP server that the user has already approved (MCP audit F12, F14, F24).
// It opens nothing itself: it returns the address the user's browser should open. The token it stores is read by the
// next session for the same root and server name. A server that is not approved, not remote, or not in the
// configuration is refused before any listener starts.

export type RemoteConnectResult =
  | { ok: true; authorizationUrl: string; alreadyAuthorized: boolean }
  | { ok: false; reason: 'unknown_server' | 'not_remote' | 'not_approved' | 'failed'; message: string };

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
  if (!(await isMcpServerApproved(options.root, spec.name, mcpServerFingerprint(spec)))) {
    return { ok: false, reason: 'not_approved', message: 'Approve this server in the configuration card before connecting it.' };
  }

  const key = tokenKey(options.root, spec.name);
  pending.get(key)?.cancel();
  pending.delete(key);
  try {
    const authorization = await startLoopbackAuthorization({
      serverUrl: spec.url,
      store: options.store ?? new TokenStore(mcpTokenStorePath()),
      key,
      fetchFn: options.fetchFn ?? createPinnedFetch(),
      now: options.now,
      ttlMs: options.ttlMs,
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

/** Test seam: the number of authorisations still waiting for their callback. */
export function pendingRemoteConnects(): number {
  return pending.size;
}
