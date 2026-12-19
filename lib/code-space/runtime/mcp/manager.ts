import { createHash } from 'node:crypto';
import type { ToolSpec } from '@/lib/agent/providers';
import { isMcpServerApproved } from '../workspaceTrust';
import { mcpServerFingerprint } from '../mcpApproval';
import { McpError } from './errors';
import { parseMcpToolName } from '../mcpRuntime';
import type { HttpServerSpec, McpServerSpec } from './configFile';
import { McpSession, type DiscoveredTool } from './session';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';

/**
 * Owns the MCP servers for one run (MCP audit F1, F3, F6, F15, F18, F21). A server starts only when the workspace is
 * trusted and this exact server (name plus fingerprint) is approved. Each tool becomes one catalogue entry, named
 * mcp__<server>__<tool>, and is pinned by a hash of its description and schema when first listed. A tool whose pin
 * changes is refused until the run restarts. A server that crashes restarts at most three times in five minutes.
 */

export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 5 * 60_000;

export interface McpCallResult {
  text: string;
  isError: boolean;
  truncated?: boolean;
  code?: string;
}

interface CatalogueEntry {
  server: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
  pin: string;
  changed: boolean;
}

export interface McpManagerOptions {
  root: string;
  /** The caller's answer from the workspace trust store. The manager never spawns without it. */
  workspaceTrusted: boolean;
  servers: McpServerSpec[];
  now?: () => number;
  /** Code-only seams for remote servers. Never read from configuration. */
  remote?: { fetch?: FetchLike; authProvider?: (spec: HttpServerSpec) => OAuthClientProvider | undefined };
}

function pinOf(tool: DiscoveredTool): string {
  return createHash('sha256').update(JSON.stringify({ description: tool.description, inputSchema: tool.inputSchema })).digest('hex');
}

/** The configuration part of the approval card. Values are never shown: only names, origins and the command. */
export function serverConfigCard(spec: McpServerSpec): string {
  if (spec.transport === 'stdio') {
    return [
      `MCP server "${spec.name}" (${spec.scope} configuration)`,
      `Command: ${spec.command}${spec.args.length ? ` ${spec.args.join(' ')}` : ''}`,
      `Environment keys: ${Object.keys(spec.env).sort().join(', ') || 'none'}`,
    ].join('\n');
  }
  return [
    `MCP server "${spec.name}" (${spec.scope} configuration)`,
    `Remote address: ${new URL(spec.url).origin}`,
    `Header names: ${Object.keys(spec.headers).sort().join(', ') || 'none'}`,
  ].join('\n');
}

export class McpManager {
  private readonly sessions = new Map<string, McpSession>();
  private readonly catalogue = new Map<string, CatalogueEntry>();
  private readonly restarts = new Map<string, number[]>();
  private readonly specs: Map<string, McpServerSpec>;
  private readonly now: () => number;

  constructor(private readonly options: McpManagerOptions) {
    this.specs = new Map(options.servers.map((server) => [server.name, server]));
    this.now = options.now ?? Date.now;
  }

  /** Brings every approved stdio server up and lists its tools. Unapproved servers are never started. */
  async prepare(): Promise<void> {
    for (const spec of this.specs.values()) {
      const approved = await this.isApproved(spec);
      if (!approved) {
        await this.stop(spec.name);
        continue;
      }
      const session = this.sessions.get(spec.name);
      if (session?.state === 'ready') continue;
      if (!this.mayRestart(spec.name)) continue;
      await this.start(spec);
    }
  }

  /** Re-lists one server's tools and marks any whose description or schema changed. */
  async refresh(serverName: string): Promise<void> {
    const session = this.sessions.get(serverName);
    if (!session || session.state !== 'ready') return;
    const { tools } = await session.listTools();
    const seen = new Set<string>();
    for (const tool of tools) {
      const key = this.key(serverName, tool.name);
      seen.add(key);
      const existing = this.catalogue.get(key);
      const pin = pinOf(tool);
      if (existing && existing.pin !== pin) {
        existing.changed = true;
      } else if (!existing) {
        this.catalogue.set(key, { server: serverName, tool: tool.name, description: tool.description, inputSchema: tool.inputSchema, pin, changed: false });
      }
    }
    for (const key of [...this.catalogue.keys()]) {
      if (key.startsWith(`mcp__${serverName}__`) && !seen.has(key)) this.catalogue.delete(key);
    }
  }

  knownToolNames(): Set<string> {
    return new Set([...this.catalogue.entries()].filter(([, entry]) => !entry.changed).map(([key]) => key));
  }

  toolSpecs(): ToolSpec[] {
    return [...this.catalogue.entries()]
      .filter(([, entry]) => !entry.changed)
      .map(([key, entry]) => ({ name: key, description: entry.description, inputSchema: entry.inputSchema }));
  }

  /**
   * The text the approval card shows for one server. It names the command or address, the environment or header names,
   * and every tool description the server has listed. Before approval nothing has been listed, so the card says so.
   */
  approvalCard(serverName: string): string {
    const spec = this.specs.get(serverName);
    if (!spec) return `${serverName}: no server is configured under this name.`;
    const lines = serverConfigCard(spec).split('\n');
    lines.push('Tools:');
    const listed = [...this.catalogue.values()].filter((entry) => entry.server === serverName);
    if (listed.length === 0) lines.push('- not listed yet: the server is not started until it is approved');
    for (const entry of listed) lines.push(`- ${entry.tool}: ${entry.description}`);
    return lines.join('\n');
  }

  async invoke(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const parsed = parseMcpToolName(name);
    const entry = this.catalogue.get(name);
    if (!parsed || !entry) return { text: `The MCP tool ${name} is not available in this run.`, isError: true, code: 'mcp_tool_unknown' };
    if (entry.changed) {
      return { text: `The MCP tool ${name} changed after it was approved, so it is refused until the run restarts.`, isError: true, code: 'mcp_tool_changed' };
    }
    const session = this.sessions.get(entry.server);
    if (!session || session.state !== 'ready') {
      return { text: `The MCP server ${entry.server} is not running.`, isError: true, code: 'mcp_server_crashed' };
    }
    try {
      const result = await session.callTool(entry.tool, args);
      return { text: result.text, isError: result.isError, truncated: result.truncated };
    } catch (error) {
      const code = error instanceof McpError ? error.code : 'mcp_call_failed';
      return { text: error instanceof Error ? error.message : String(error), isError: true, code };
    }
  }

  async close(): Promise<void> {
    for (const name of [...this.sessions.keys()]) await this.stop(name);
  }

  private key(server: string, tool: string): string {
    return `mcp__${server}__${tool}`;
  }

  private async isApproved(spec: McpServerSpec): Promise<boolean> {
    if (!this.options.workspaceTrusted) return false;
    return isMcpServerApproved(this.options.root, spec.name, mcpServerFingerprint(spec));
  }

  private mayRestart(name: string): boolean {
    const now = this.now();
    const recent = (this.restarts.get(name) ?? []).filter((at) => now - at < RESTART_WINDOW_MS);
    this.restarts.set(name, recent);
    return recent.length < MAX_RESTARTS;
  }

  private async start(spec: McpServerSpec): Promise<void> {
    this.restarts.set(spec.name, [...(this.restarts.get(spec.name) ?? []), this.now()]);
    await this.stop(spec.name);
    const remote = spec.transport === 'http' ? this.options.remote : undefined;
    const session = new McpSession(spec, {
      cwd: this.options.root,
      fetch: remote?.fetch,
      authProvider: spec.transport === 'http' ? remote?.authProvider?.(spec) : undefined,
    });
    this.sessions.set(spec.name, session);
    try {
      await session.start();
      const { tools } = await session.listTools();
      this.replaceCatalogue(spec.name, tools);
    } catch {
      await session.close();
      this.dropCatalogue(spec.name);
    }
  }

  private replaceCatalogue(server: string, tools: DiscoveredTool[]): void {
    this.dropCatalogue(server);
    for (const tool of tools) {
      this.catalogue.set(this.key(server, tool.name), {
        server,
        tool: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        pin: pinOf(tool),
        changed: false,
      });
    }
  }

  private dropCatalogue(server: string): void {
    for (const key of [...this.catalogue.keys()]) {
      if (this.catalogue.get(key)?.server === server) this.catalogue.delete(key);
    }
  }

  private async stop(server: string): Promise<void> {
    const session = this.sessions.get(server);
    this.sessions.delete(server);
    this.dropCatalogue(server);
    if (session) await session.close();
  }
}
