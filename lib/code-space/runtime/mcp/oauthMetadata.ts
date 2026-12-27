import { buildDiscoveryUrls, discoverOAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

/**
 * The authorisation server's facts that the flow needs. Read as raw JSON: the SDK's schema drops fields it does not
 * know, and the `iss` flag (RFC 9207) is one of them. Null when the server publishes nothing readable.
 */
export interface AuthServerFacts {
  issuer?: string;
  /** The server says it sends `iss` on its redirect. Then a redirect without one is refused. */
  issParameter: boolean;
  revocationEndpoint?: string;
}

/**
 * `strict` rethrows a network failure or a 5xx answer, so the caller can tell "unknown" from "no metadata". Without it, both give null.
 */
export async function discoverAuthServer(serverUrl: string, fetchFn: FetchLike, strict = false): Promise<AuthServerFacts | null> {
  try {
    const resource = await discoverOAuthProtectedResourceMetadata(serverUrl, {}, fetchFn).catch(() => undefined);
    const authServer = resource?.authorization_servers?.[0] ?? new URL(serverUrl).origin;
    for (const candidate of buildDiscoveryUrls(authServer)) {
      const response = await fetchFn(candidate.url, { headers: { accept: 'application/json' } }).catch((error: unknown) => {
        if (strict) throw error;
        return null;
      });
      if (strict && response && response.status >= 500) throw new Error('discovery answered with a server error');
      if (!response?.ok) continue;
      const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!raw || typeof raw !== 'object') continue;
      return {
        issuer: typeof raw.issuer === 'string' ? raw.issuer : undefined,
        issParameter: raw.authorization_response_iss_parameter_supported === true,
        revocationEndpoint: typeof raw.revocation_endpoint === 'string' ? raw.revocation_endpoint : undefined,
      };
    }
    return null;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}
