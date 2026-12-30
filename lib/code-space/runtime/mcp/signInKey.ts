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
 * Once a person-list server has signed in under the person-wide key, the folder sign-ins for the same name and address are removed, so
 * the sign-in lives in one place. Only a token key of this form is considered; a stored secret is never matched.
 */
export async function moveFolderSignInsAway(store: TokenStore, serverName: string, url: string): Promise<void> {
  const person = personSignInKey(serverName);
  const folderKey = new RegExp(`^[0-9a-f]{16}:${serverName.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}$`);
  for (const key of await store.keys()) {
    if (key === person || !folderKey.test(key)) continue;
    const entry = await store.read(key);
    if (entry.serverUrl !== undefined && entry.serverUrl !== url) continue;
    await store.clear(key);
  }
}
