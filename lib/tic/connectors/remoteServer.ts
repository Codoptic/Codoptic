/**
 * Remote tool servers: a token for one is typed in the app's Connections field and kept in the keychain (through the same
 * secret store the person's list uses). A token is never taken in chat: a chat input that carries one is refused.
 */
import { addUserServer, removeUserServer, setUserServerDisabled } from '@/lib/code-space/runtime/mcp/userServers';
import { readMcpConfigFile } from '@/lib/code-space/runtime/mcp/configFile';
import type { TokenStore } from '@/lib/code-space/runtime/mcp/oauth';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { mcpServerFingerprint } from '@/lib/code-space/runtime/mcpApproval';

const TOKEN_KEY = /token|secret|password|passwd|api[_-]?key|authorization|credential|bearer/i;

/** The first input key that would carry a credential, or null. Used before anything is asked or connected. */
export function tokenKeyIn(input: Record<string, unknown>): string | null {
  return Object.keys(input).find((key) => TOKEN_KEY.test(key)) ?? null;
}

export const TOKEN_REFUSAL = 'A token is not taken in chat. Type it in Connections in the app, which keeps it in the keychain.';

const SECRET_IN_VALUE = [
  /(^|[\s=])--?(token|key|secret|password|passwd|api[_-]?key|auth|authorization|credential)(=|\s|$)/i,
  /\bBearer\s+\S/i,
  /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/,
  /[?&#](api[_-]?key|key|token|secret|password|access_token|auth)=/i,
];
/** A long random-looking word with both letters and digits, as keys and tokens are. */
const looksLikeKey = (word: string): boolean => word.length >= 32 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(word) && /[A-Za-z]/.test(word) && /[0-9]/.test(word);

/**
 * A secret written inside a command, an argument or an address: a --token=… flag, a Bearer value, a key-shaped word, a
 * key in the query string, or a user and password in the address. Such input is refused, whatever its names are.
 */
export function secretInValue(input: Record<string, unknown>): string | null {
  const url = typeof input.url === 'string' ? input.url : '';
  if (url) {
    if (SECRET_IN_VALUE.slice(3).some((pattern) => pattern.test(url))) return 'url';
    try {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) return 'url';
    } catch {
      // Not an address: the connect step refuses it on its own.
    }
  }
  const parts = [typeof input.command === 'string' ? input.command : '', ...(Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string') : [])];
  for (const part of parts) {
    if (SECRET_IN_VALUE.slice(0, 3).some((pattern) => pattern.test(part))) return part.slice(0, 20);
    if (part.split(/\s+/).some(looksLikeKey)) return 'key-shaped word';
  }
  return null;
}

/** What the save does after the token is stored: approve the changed definition and check the server, in the same action. */
export interface TokenFinish {
  approve: (name: string, fingerprint: string) => Promise<boolean>;
  check: (spec: McpServerSpec) => Promise<string[]>;
}

/**
 * Puts a token for a remote server in the secret store. The list keeps only a reference to it. The definition changes
 * with the token, so it is approved again and checked here, by the person’s own action; a server that still does not
 * answer is kept with a plain reason.
 */
export async function saveConnectionToken(file: string, name: string, token: string, store: TokenStore, finish?: TokenFinish): Promise<{ ok: true; tools?: string[] } | { ok: false; reason: string }> {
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
  if (!finish) return { ok: true };
  const again = await readMcpConfigFile(file, 'user');
  const saved = again.ok ? again.servers.find((item) => item.name === name) : undefined;
  if (!saved) return { ok: false, reason: `No server called “${name}” is connected.` };
  if (!(await finish.approve(name, mcpServerFingerprint(saved)))) return { ok: false, reason: 'The token is saved, but the server was not approved, so it is not usable yet.' };
  await setUserServerDisabled(file, name, false);
  const tools = await finish.check(saved).catch(() => [] as string[]);
  if (!tools.length) return { ok: false, reason: `The token is saved, but “${name}” did not answer with any tools. Check the token, then test it again.` };
  return { ok: true, tools };
}
