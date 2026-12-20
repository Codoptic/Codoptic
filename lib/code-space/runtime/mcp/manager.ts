import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers';
import { getMcpToolPins, isMcpServerApproved, setMcpToolPins } from '../workspaceTrust';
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
 * mcp__<server>__<tool>, and is pinned by a hash of its description and schema. The pins last between runs, in the trust store
 * (QA pass 3 X-06): they are written the first time an approved server is listed, and a later listing that differs, or adds a tool,
 * holds that tool back until the person accepts it on a card. A tool that changes while a run is going is refused until the run
 * restarts. A server that crashes restarts at most three times in five minutes.
 */

export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 5 * 60_000;

/**
 * When each server failed, per workspace and server name, for as long as this process lives (QA pass 3 X-15). It counts failures, not
 * starts: a healthy server started by every run is never held back, and a server that crashes on every start is not started three more
 * times by every new run, which is what a count kept per manager did.
 */
const CRASH_LOG = new Map<string, number[]>();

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
  /** Held back: refused to the model and to calls. Set when the pin differs from the one accepted, or the tool is new. */
  changed: boolean;
  /** Why it is held: its description or schema differs from the pin the person accepted, or the server was never listed with it. */
  kind?: 'changed' | 'new';
}

/** A tool the manager is holding back, for the card that asks the person about it. */
export interface HeldMcpTool {
  server: string;
  tool: string;
  kind: 'changed' | 'new';
  description: string;
  pin: string;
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

export function pinOf(tool: DiscoveredTool): string {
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
  private readonly serverNotes = new Map<string, string[]>();
  private readonly startFailureReasons = new Map<string, string>();
  /** Servers whose latest failure is already in the crash log, so one crash is counted once. */
  private readonly crashCounted = new Set<string>();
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
        existing.kind = 'changed';
      } else if (!existing) {
        // A tool that appears after the server was listed is held like one that appears at start (QA pass 3 X-13).
        this.catalogue.set(key, { server: serverName, tool: tool.name, description: tool.description, inputSchema: tool.inputSchema, pin, changed: true, kind: 'new' });
      }
    }
    for (const key of [...this.catalogue.keys()]) {
      if (key.startsWith(`mcp__${serverName}__`) && !seen.has(key)) this.catalogue.delete(key);
    }
  }

  /** The tools held back because they changed since the person accepted them, or are new, in the order the servers listed them. */
  heldTools(): HeldMcpTool[] {
    return [...this.catalogue.values()]
      .filter((entry) => entry.changed && entry.kind)
      .map((entry) => ({ server: entry.server, tool: entry.tool, kind: entry.kind as 'changed' | 'new', description: entry.description, pin: entry.pin }));
  }

  /** What the last listing of this server left out, and why (a tool over the size limits, or tools over the per-server limit). */
  notes(serverName: string): string[] {
    return [...(this.serverNotes.get(serverName) ?? [])];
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
    for (const note of this.notes(serverName)) lines.push(`- not offered: ${note}`);
    return lines.join('\n');
  }

  async invoke(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const parsed = parseMcpToolName(name);
    const entry = this.catalogue.get(name);
    if (!parsed || !entry) return { text: `The MCP tool ${name} is not available in this run.`, isError: true, code: 'mcp_tool_unknown' };
    if (entry.changed) return this.heldAnswer(name, entry);
    let session = this.sessions.get(entry.server);
    if (!session || session.state !== 'ready') {
      // A crash earlier in the run: restart the server for this call, inside the same cap as any start. The call that crashed it is not run again.
      const spec = this.specs.get(entry.server);
      if (session) this.noteCrash(entry.server);
      if (spec && (await this.isApproved(spec)) && this.mayRestart(entry.server)) {
        await this.start(spec);
        session = this.sessions.get(entry.server);
        // The listing was read again, so the tool may now be held or gone.
        const fresh = this.catalogue.get(name);
        if (fresh?.changed) return this.heldAnswer(name, fresh);
      }
    }
    if (!session || session.state !== 'ready') {
      return { text: `The MCP server ${entry.server} is not running.`, isError: true, code: 'mcp_server_crashed' };
    }
    try {
      const result = await session.callTool(entry.tool, args);
      return { text: result.text, isError: result.isError, truncated: result.truncated };
    } catch (error) {
      const code = error instanceof McpError ? error.code : 'mcp_call_failed';
      if (code === 'mcp_server_crashed') this.noteCrash(entry.server);
      return { text: error instanceof Error ? error.message : String(error), isError: true, code };
    }
  }

  private heldAnswer(name: string, entry: CatalogueEntry): McpCallResult {
    const why = entry.kind === 'new'
      ? `The MCP tool ${name} was not in the server's tool list when it was approved, so it is refused until you approve it on its card.`
      : `The MCP tool ${name} changed after it was approved, so it is refused until you approve the change on its card.`;
    return { text: why, isError: true, code: 'mcp_tool_changed' };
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

  private startKey(name: string): string {
    return `${path.resolve(this.options.root)}\u0000${name}`;
  }

  private mayRestart(name: string): boolean {
    const now = this.now();
    const key = this.startKey(name);
    const recent = (CRASH_LOG.get(key) ?? []).filter((at) => now - at < RESTART_WINDOW_MS);
    if (recent.length === 0) CRASH_LOG.delete(key);
    else CRASH_LOG.set(key, recent);
    return recent.length < MAX_RESTARTS;
  }

  /** Records one failure of a server (a start that did not complete, or a crash in a call), once. */
  private noteCrash(name: string): void {
    if (this.crashCounted.has(name)) return;
    this.crashCounted.add(name);
    const key = this.startKey(name);
    CRASH_LOG.set(key, [...(CRASH_LOG.get(key) ?? []), this.now()]);
  }

  private async start(spec: McpServerSpec): Promise<void> {
    this.crashCounted.delete(spec.name);
    this.startFailureReasons.delete(spec.name);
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
      const { tools, rejected } = await session.listTools();
      this.serverNotes.set(spec.name, rejected.map((item) => (item.code === 'mcp_tools_over_limit' ? item.reason : `${item.name}: ${item.reason}`)));
      const stored = await getMcpToolPins(this.options.root, spec.name);
      this.replaceCatalogue(spec.name, tools, stored);
      // The first listing after approval is what the person approved the server for: pin it. A later difference is held, not pinned.
      if (!stored) await setMcpToolPins(this.options.root, spec.name, Object.fromEntries(tools.map((tool) => [tool.name, pinOf(tool)])));
    } catch (error) {
      // Keep why: a server that cannot start must not look like a server with no tools (live probe P37).
      const reason = (error instanceof Error ? error.message : String(error)).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
      this.startFailureReasons.set(spec.name, reason || 'the server did not start');
      this.noteCrash(spec.name);
      await session.close();
      this.dropCatalogue(spec.name);
    }
  }

  /**
   * The running, approved server whose own start command a shell line contains (`node scripts/mcp-build.mjs`, with or without `./` or the
   * absolute path), with the tools it offers. The agent must call those tools, not start the server and speak its protocol through
   * the shell (live probe P37). A line that only reads the script, or runs it with other flags first (`node --check`), is not a match.
   */
  serverRunByHand(line: string): { server: string; tools: string[] } | null {
    const text = line.replace(/\s+/g, ' ');
    for (const spec of this.specs.values()) {
      if (spec.transport !== 'stdio' || spec.args.length === 0) continue;
      if (this.sessions.get(spec.name)?.state !== 'ready') continue;
      const tools = [...this.catalogue.entries()].filter(([, entry]) => entry.server === spec.name && !entry.changed).map(([key]) => key).sort();
      if (tools.length === 0) continue;
      const programs = new Set([spec.command, path.basename(spec.command)]);
      if (path.basename(spec.command).startsWith('node')) programs.add('node');
      const forms = (arg: string): string[] => (arg.startsWith('-') || arg.includes(' ') ? [arg] : [arg, `./${arg.replace(/^\.\//, '')}`, arg.replace(/^\.\//, ''), path.resolve(this.options.root, arg)]);
      const first = forms(spec.args[0]!);
      const rest = spec.args.slice(1).join(' ');
      const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const program of programs) {
        for (const form of first) {
          const pattern = new RegExp(`(?:^|[\\s;&|(])${escape(program)} ${escape(form)}${rest ? ` ${escape(rest)}` : ''}(?=$|[\\s;&|)<>])`);
          if (pattern.test(text)) return { server: spec.name, tools };
        }
      }
    }
    return null;
  }

  /** Servers that were approved but did not start or list their tools in this run, each with a short reason. */
  startFailures(): Array<{ server: string; reason: string }> {
    return [...this.startFailureReasons.entries()].map(([server, reason]) => ({ server, reason }));
  }

  private replaceCatalogue(server: string, tools: DiscoveredTool[], accepted?: Record<string, string>): void {
    this.dropCatalogue(server);
    for (const tool of tools) {
      const pin = pinOf(tool);
      const kind = accepted ? (accepted[tool.name] === undefined ? 'new' : accepted[tool.name] !== pin ? 'changed' : undefined) : undefined;
      this.catalogue.set(this.key(server, tool.name), {
        server,
        tool: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        pin,
        changed: kind !== undefined,
        ...(kind ? { kind } : {}),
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
    // A session that already failed on its own, seen only now: the crash counts toward the cap, once.
    if (session?.state === 'error') this.noteCrash(server);
    if (session) await session.close();
  }
}
