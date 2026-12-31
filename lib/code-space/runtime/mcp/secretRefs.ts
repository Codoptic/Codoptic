import { McpError } from './errors';
import { type TokenStore } from './oauth';

/**
 * Secret values for server headers. mcp.json holds only a reference such as "Bearer {secret:docs}"; the value is kept in the same
 * store as sign-ins (sealed when a Keychain key exists). A reference is filled in when the server starts. Errors name the secret,
 * never its value.
 */

export const SECRET_REF_PATTERN = /\{secret:([a-z][a-z0-9-]{0,31})\}/g;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

const accountOf = (name: string) => `secret:${name}`;

export async function setSecret(store: TokenStore, name: string, value: string): Promise<void> {
  if (!NAME.test(name)) throw new McpError('mcp_secret_name_invalid', 'a secret name is lowercase letters, digits and hyphens, up to 32');
  if (!value || /[\r\n\0]/.test(value) || value.length > 4096) throw new McpError('mcp_secret_invalid', 'the secret is empty, too long or has a line break');
  await store.update(accountOf(name), { secret: value });
  // Read back before anything refers to it: a write that did not stick must not leave a reference to nothing.
  if ((await store.read(accountOf(name))).secret !== value) throw new McpError('mcp_secret_failed', 'the secret was not stored as written');
}

/** Fills every {secret:NAME} in the headers. A missing secret fails the server and names it, never its value. */
export async function resolveSecretHeaders(
  headers: Record<string, string>,
  store: TokenStore | undefined,
): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; code: string; reason: string }> {
  const out: Record<string, string> = {};
  for (const [header, value] of Object.entries(headers)) {
    const names = [...value.matchAll(SECRET_REF_PATTERN)].map((match) => match[1] ?? '');
    let filled = value;
    for (const name of names) {
      const secret = store ? (await store.read(accountOf(name))).secret : undefined;
      if (secret === undefined) return { ok: false, code: 'mcp_secret_missing', reason: `needs the secret ${name}, which is not stored: add the server again with its token` };
      filled = filled.split(`{secret:${name}}`).join(secret);
    }
    out[header] = filled;
  }
  return { ok: true, headers: out };
}

/** Removes a stored secret (a typed key). The list entry that refers to it is removed by the caller. */
export async function forgetSecret(store: TokenStore, name: string): Promise<void> {
  await store.clear(accountOf(name));
}

/** The reference a typed bearer token is stored behind, and the header value that holds it. */
export function bearerReference(serverName: string): string {
  return `Bearer {secret:${serverName.slice(0, 31)}}`;
}
