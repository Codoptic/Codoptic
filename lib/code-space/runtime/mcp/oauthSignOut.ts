import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { discoverAuthServer } from './oauthMetadata';
import type { TokenStore } from './oauth';

/**
 * Signs out of a remote server (RFC 7009). The tokens go to the server's revocation endpoint when it publishes one; then the
 * stored entry is removed whatever the server said, so a failed revoke never keeps the person signed in on this computer.
 */
export interface SignOutResult {
  /** revoked: the server confirmed. no_endpoint: it publishes no revocation, so the token lives until it expires. failed: the call did not succeed. */
  revocation: 'revoked' | 'no_endpoint' | 'failed' | 'nothing_to_revoke';
}

export async function signOutOfServer(options: { serverUrl: string; store: TokenStore; key: string; fetchFn: FetchLike }): Promise<SignOutResult> {
  const entry = await options.store.read(options.key);
  const tokens = entry.tokens;
  let revocation: SignOutResult['revocation'] = 'nothing_to_revoke';
  if (tokens?.access_token || tokens?.refresh_token) {
    const facts = await discoverAuthServer(options.serverUrl, options.fetchFn);
    if (!facts?.revocationEndpoint) {
      revocation = 'no_endpoint';
    } else {
      revocation = 'failed';
      try {
        // Refresh token first: revoking it also ends the access tokens made from it.
        const token = tokens.refresh_token ?? tokens.access_token ?? '';
        const body = new URLSearchParams({
          token,
          token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token',
        });
        if (entry.client?.client_id) body.set('client_id', entry.client.client_id);
        const response = await options.fetchFn(facts.revocationEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
        if (response.ok) revocation = 'revoked';
      } catch {
        // The server could not be reached. The local sign-out still happens below.
      }
    }
  }
  await options.store.clear(options.key);
  return { revocation };
}
