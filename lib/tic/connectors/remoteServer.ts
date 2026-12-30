/**
 * Remote tool servers: a token for one is typed in the app's Connections field and kept in the keychain (through the same
 * secret store the person's list uses). A token is never taken in chat: a chat input that carries one is refused.
 */
import { addUserServer, removeUserServer } from '@/lib/code-space/runtime/mcp/userServers';
import { readMcpConfigFile } from '@/lib/code-space/runtime/mcp/configFile';
import type { TokenStore } from '@/lib/code-space/runtime/mcp/oauth';

const TOKEN_KEY = /token|secret|password|passwd|api[_-]?key|authorization|credential|bearer/i;

/** The first input key that would carry a credential, or null. Used before anything is asked or connected. */
export function tokenKeyIn(input: Record<string, unknown>): string | null {
  return Object.keys(input).find((key) => TOKEN_KEY.test(key)) ?? null;
}

export const TOKEN_REFUSAL = 'A token is not taken in chat. Type it in Connections in the app, which keeps it in the keychain.';

/** Puts a token for a remote server in the secret store. The list keeps only a reference to it. */
export async function saveConnectionToken(file: string, name: string, token: string, store: TokenStore): Promise<{ ok: true } | { ok: false; reason: string }> {
  const read = await readMcpConfigFile(file, 'user');
  const spec = read.ok ? read.servers.find((item) => item.name === name) : undefined;
  if (!spec) return { ok: false, reason: `No server called “${name}” is connected.` };
  if (spec.transport !== 'http') return { ok: false, reason: 'A token is kept only for a remote server.' };
  const value = token.trim();
  if (!value || value.length > 4096) return { ok: false, reason: 'The token is empty or too long.' };
  // Removed and added again with the token, so the list points at the stored secret. If that fails, the server comes back without it.
  await removeUserServer(file, name);
  try {
    await addUserServer(file, { name, url: spec.url, token: value }, store);
  } catch {
    await addUserServer(file, { name, url: spec.url }).catch(() => undefined);
    return { ok: false, reason: 'The token could not be stored, so the server was kept without it.' };
  }
  return { ok: true };
}
