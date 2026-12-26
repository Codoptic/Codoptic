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

export function fetchToolServers(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<ToolServerList>> {
  return call(fetcher, `${STATUS_URL}?rootPath=${encodeURIComponent(rootPath)}`, { method: 'GET' }, 'The tool servers could not be read', (payload) => {
    const value = payload as Partial<ToolServerList> | null;
    return value && Array.isArray(value.servers) ? { servers: value.servers, findings: Array.isArray(value.findings) ? value.findings.map(String) : [] } : null;
  });
}

export type NewServer = { name: string; url: string } | { name: string; command: string; args: string[] };

export function addToolServer(server: NewServer, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'add', ...server }), 'The server could not be added', () => true);
}

export function setToolServerOff(name: string, disabled: boolean, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  return call(fetcher, SERVERS_URL, json({ action: 'toggle', name, disabled }), 'The server could not be changed', () => true);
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

export function setPluginApproval(rootPath: string, plugin: PluginReport, approve: boolean, fetcher: Fetcher = fetchWithTimeout): Promise<ToolServersOutcome<true>> {
  const body = approve ? { action: 'approve', projectRoot: rootPath, plugin: plugin.name, digest: plugin.digest } : { action: 'revoke', projectRoot: rootPath, plugin: plugin.name };
  return call(fetcher, PLUGINS_URL, json(body), 'The plugin could not be changed', () => true);
}
