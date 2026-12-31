import { EVERY_PROJECT } from '../workspaceTrust';
import { tokenKey, type TokenStore } from './oauth';
import type { McpServerSpec } from './configFile';

/**
 * Which key a remote server's sign-in is kept under. A server from the person's own list (scope 'user') has one sign-in for every
 * project, under the person-wide key, which the Plugins page and both agents read. A sign-in made earlier for one folder keeps
 * working until the person reconnects the server: it is read only when it was made for the same address, or before addresses were recorded.
 */

/** The person-wide key of a server from the person's own list. */
export function personSignInKey(serverName: string): string {
  return tokenKey(EVERY_PROJECT, serverName);
}

/** The keys a folder sign-in of this server name has: a folder's token key is a 16-character hash, a colon, then the name. Secrets never match. */
function folderKeyPattern(serverName: string): RegExp {
  const escaped = serverName.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  return new RegExp(`^[0-9a-f]{16}:${escaped}$`);
}

/** The sign-in key a remote server reads and writes for this folder. */
export async function signInKeyFor(store: TokenStore, root: string, spec: McpServerSpec): Promise<string> {
  if (spec.scope !== 'user' || spec.transport !== 'http') return tokenKey(root, spec.name);
  const person = personSignInKey(spec.name);
  if ((await store.read(person)).tokens) return person;
  const folder = tokenKey(root, spec.name);
  const entry = await store.read(folder);
  if (entry.tokens && (entry.serverUrl === undefined || entry.serverUrl === spec.url)) return folder;
  return person;
}

/** The sign-in key of each remote server in the list, computed before a run starts (the run's auth provider is made synchronously). */
export async function signInKeysFor(store: TokenStore, root: string, servers: McpServerSpec[]): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const spec of servers) {
    if (spec.transport === 'http') keys.set(spec.name, await signInKeyFor(store, root, spec));
  }
  return keys;
}

/**
 * The key the Plugins page reads a person-list server's sign-in from: the person-wide one, or a folder sign-in still valid for this address.
 * Without a sign-in anywhere it is the person-wide key, which holds nothing.
 */
export async function signInKeyOf(store: TokenStore, spec: McpServerSpec): Promise<string> {
  const person = personSignInKey(spec.name);
  if (spec.transport !== 'http') return person;
  if ((await store.read(person)).tokens) return person;
  const pattern = folderKeyPattern(spec.name);
  for (const key of await store.keys()) {
    if (!pattern.test(key)) continue;
    const entry = await store.read(key);
    if (entry.tokens && (entry.serverUrl === undefined || entry.serverUrl === spec.url)) return key;
  }
  return person;
}

/**
 * Once a person-list server has signed in under the person-wide key, the folder sign-ins for the same name and address are removed, so
 * the sign-in lives in one place. Only a token key of this form is considered; a stored secret is never matched.
 */
export async function moveFolderSignInsAway(store: TokenStore, serverName: string, url: string | undefined): Promise<void> {
  const person = personSignInKey(serverName);
  const pattern = folderKeyPattern(serverName);
  for (const key of await store.keys()) {
    if (key === person || !pattern.test(key)) continue;
    const entry = await store.read(key);
    if (entry.serverUrl !== undefined && entry.serverUrl !== url) continue;
    await store.clear(key);
  }
}
