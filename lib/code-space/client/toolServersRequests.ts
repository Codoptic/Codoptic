import { fetchWithTimeout, type FetchWithTimeoutInit } from './fetchWithTimeout';
import type { ServerStatus } from '../runtime/mcp/serverStatus';
import type { PluginReport } from '../runtime/mcp/plugins';

/**
 * Requests for the Tool servers screen. Every call resolves to an outcome and never throws, so the screen can show the
 * server's own words. Changes go through the approval-protected routes (lib/security/approvalAuthority.ts).
 */

export type ToolServersOutcome<T> = { ok: true; value: T } | { ok: false; error: string };
export type Fetcher = (input: RequestInfo | URL, init?: FetchWithTimeoutInit) => Promise<Response>;

const TIMEOUT_MS = 30_000;
const STATUS_URL = '/api/code-space/mcp/status';
const SERVERS_URL = '/api/code-space/mcp/servers';
const CONNECT_URL = '/api/code-space/mcp/connect';
const SIGNOUT_URL = '/api/code-space/mcp/signout';
const PLUGINS_URL = '/api/code-space/mcp/plugins';

export interface ToolServerList {
  servers: ServerStatus[];
  findings: string[];
  /** Where sign-ins are kept: the macOS Keychain, or the file the person can read alone when there is no Keychain. */
  tokenStorage?: 'keychain' | 'file';
}

async function failure(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.slice(0, 300);
  } catch {
    // Not JSON.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

async function call<T>(fetcher: Fetcher, url: string, init: FetchWithTimeoutInit, fallback: string, read: (payload: unknown) => T | null): Promise<ToolServersOutcome<T>> {
  try {
    const response = await fetcher(url, { timeoutMs: TIMEOUT_MS, ...init });
    if (!response.ok) return { ok: false, error: await failure(response, fallback) };
    const value = read(await response.json());
    return value === null ? { ok: false, error: `${fallback}: the server sent an unexpected answer.` } : { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const json = (body: unknown): FetchWithTimeoutInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const readList = (payload: unknown): ToolServerList | null => {
  const value = payload as Partial<ToolServerList> | null;
  const storage = (payload as { tokenStorage?: unknown } | null)?.tokenStorage;
  return value && Array.isArray(value.servers)
    ? { servers: value.servers, findings: Array.isArray(value.findings) ? value.findings.map(String) : [], tokenStorage: storage === 'keychain' ? 'keychain' : 'file' }
    : null;
};

/** Reads the list. Starts nothing: a server that is not running shows as not checked. */
export function fetchToolServers(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<ToolServerList>> {
  return call(fetcher, `${STATUS_URL}?rootPath=${encodeURIComponent(rootPath)}`, { method: 'GET' }, 'The tool servers could not be read', readList);
}

/** Checks every server now, which starts the approved ones as a run would. */
export function checkToolServers(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<ToolServerList>> {
  return call(fetcher, STATUS_URL, json({ rootPath }), 'The tool servers could not be checked', readList);
}

export type NewServer = { name: string; url: string; token?: string } | { name: string; command: string; args: string[] };

export function addToolServer(server: NewServer, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'add', ...server }), 'The server could not be added', () => true);
}

export function setToolServerOff(name: string, disabled: boolean, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'toggle', name, disabled }), 'The server could not be changed', () => true);
}

/** Approves a server for exactly the configuration that was shown. */
export function approveToolServer(rootPath: string, name: string, fingerprint: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'approve', projectRoot: rootPath, name, fingerprint }), 'The server could not be approved', () => true);
}

export function removeToolServer(name: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'remove', name }), 'The server could not be removed', () => true);
}

/** The address to open for the person's sign-in. The browser opens it, on the person's click only. */
export function startToolServerSignIn(rootPath: string, name: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<string>> {
  return call(fetcher, CONNECT_URL, json({ projectRoot: rootPath, server: name }), 'The sign-in could not start', (payload) => {
    const url = (payload as { authorizationUrl?: unknown } | null)?.authorizationUrl;
    return typeof url === 'string' ? url : null;
  });
}

export function signOutToolServer(rootPath: string, name: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<string>> {
  return call(fetcher, SIGNOUT_URL, json({ projectRoot: rootPath, server: name }), 'The sign-out did not complete', (payload) => {
    const revocation = (payload as { revocation?: unknown } | null)?.revocation;
    return typeof revocation === 'string' ? revocation : null;
  });
}

/** The plugins the folders hold, and what each adds. Approval is set with setPluginApproval, at the digest shown. */
export function fetchPlugins(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<PluginReport[]>> {
  return call(fetcher, `${STATUS_URL}?rootPath=${encodeURIComponent(rootPath)}`, { method: 'GET' }, 'The plugins could not be read', (payload) => {
    const plugins = (payload as { plugins?: unknown } | null)?.plugins;
    return Array.isArray(plugins) ? (plugins as PluginReport[]) : null;
  });
}

export interface GitPluginPreview {
  commit: string;
  preview: { name: string; commit: string; skills: string[]; commands: string[]; agents: string[]; servers: string[]; hookEvents: string[]; warnings: string[] };
}

export interface GitPluginDiff {
  commit: string;
  warnings: string[];
  diff: { digestChanged: boolean; skills: { added: string[]; removed: string[] }; commands: { added: string[]; removed: string[] }; agents: { added: string[]; removed: string[] }; servers: { added: string[]; removed: string[] }; hookEvents: { added: string[]; removed: string[] } };
}

/** Looks an address and an optional branch or tag up to one commit, and says what that commit contains. Nothing is installed. */
export function previewGitPlugin(url: string, ref: string | undefined, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<GitPluginPreview>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'preview', url, ...(ref ? { ref } : {}) }), 'The address could not be read', (payload) => payload as GitPluginPreview | null);
}

/** Installs exactly the commit that was previewed, on the person's OK. */
export function addGitPlugin(url: string, commit: string, ref: string | undefined, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<string>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'add', url, commit, ...(ref ? { ref } : {}) }), 'The plugin could not be added', (payload) => {
    const name = (payload as { name?: unknown } | null)?.name;
    return typeof name === 'string' ? name : null;
  });
}

/** Lists the plugins a marketplace address offers, at its branch or tag's commit. */
export function listGitMarketplace(url: string, ref: string | undefined, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<{ commit: string; plugins: Array<{ name: string; description: string; source: string }> }>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'marketplace', url, ...(ref ? { ref } : {}) }), 'The marketplace could not be read', (payload) => payload as { commit: string; plugins: Array<{ name: string; description: string; source: string }> } | null);
}

/** Adds one marketplace plugin, from the commit the listing was read at. */
export function addMarketplacePlugin(url: string, commit: string, ref: string | undefined, source: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<string>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'marketplace-add', url, commit, source, ...(ref ? { ref } : {}) }), 'The plugin could not be added', (payload) => {
    const name = (payload as { name?: unknown } | null)?.name;
    return typeof name === 'string' ? name : null;
  });
}

/** What a check for an update to an installed git plugin would change. Nothing is replaced until applyPluginUpdate. */
export function checkPluginUpdate(plugin: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<GitPluginDiff>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'check', plugin }), 'The update could not be checked', (payload) => payload as GitPluginDiff | null);
}

/** Applies the update that was checked, at the commit it showed. */
export function applyPluginUpdate(plugin: string, commit: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, `${PLUGINS_URL}/git`, json({ action: 'apply', plugin, commit }), 'The update could not be applied', () => true);
}

/** Saves the values a plugin asked for. Empty fields are skipped; a stored value is never sent back to the screen. */
export function setPluginOptions(rootPath: string, plugin: string, values: Record<string, string>, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, `${PLUGINS_URL}/options`, json({ projectRoot: rootPath, plugin, values }), 'The settings could not be saved', () => true);
}

export function setPluginApproval(rootPath: string, plugin: PluginReport, approve: boolean, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  const body = approve ? { action: 'approve', projectRoot: rootPath, plugin: plugin.name, digest: plugin.digest } : { action: 'revoke', projectRoot: rootPath, plugin: plugin.name };
  return call(fetcher, PLUGINS_URL, json(body), 'The plugin could not be changed', () => true);
}
