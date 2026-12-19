import { createHash } from 'node:crypto';

/**
 * MCP server identity for approval (Phase 2 of the extension-audit workstream). A server is approved for one
 * workspace, under one name, and only for the fingerprint the user approved. The fingerprint covers what the
 * server runs or where it connects, and the NAMES of its environment and header entries, never their values:
 * a rotated token does not re-ask, a different program, argument, URL or entry does.
 */

/**
 * Lowercase letters, digits and single hyphens, starting with a letter, at most 32 characters. No underscore: the tool
 * name separator is a double underscore, so a server name with one would be ambiguous (MCP audit F9).
 */
export const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function parseMcpServerName(name: string): string | null {
  return MCP_SERVER_NAME_PATTERN.test(name) ? name : null;
}

export interface McpServerConfig {
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

/** SHA-256 over the approval-relevant shape. Values of env and headers are never read. */
export function mcpServerFingerprint(config: McpServerConfig): string {
  const shape = {
    transport: config.transport,
    command: config.command ?? null,
    args: config.args ?? [],
    url: config.url ?? null,
    envKeys: Object.keys(config.env ?? {}).sort(),
    headerKeys: Object.keys(config.headers ?? {}).sort(),
  };
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}
