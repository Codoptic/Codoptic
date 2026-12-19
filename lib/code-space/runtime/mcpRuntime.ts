import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  url?: string;
}

export interface McpConfig {
  mcpServers?: Record<string, McpServerConfig>;
}

export async function loadMcpConfig(root: string): Promise<McpConfig> {
  try {
    const raw = await fs.readFile(path.join(root, 'mcp.json'), 'utf8');
    return JSON.parse(raw) as McpConfig;
  } catch {
    return {};
  }
}

/**
 * The MCP tools the model may call. One entry per server tool, named mcp__<server>__<tool>, from the server's
 * own tools/list (Phase 3). Until a transport exists no server can list tools, so none is offered.
 *
 * The old list held one `mcp__<server>__invoke` entry per server and took the real tool from the input. The gate
 * decided on the entry name, so one approval covered every tool on that server (audit MCP-1).
 */
export function listMcpToolSpecs(_config: McpConfig): ToolSpec[] {
  return [];
}

/** Names the executor accepts as MCP tools. A name outside this set is denied before the approval gate. */
export function knownMcpToolNames(config: McpConfig): Set<string> {
  return new Set(listMcpToolSpecs(config).map((spec) => spec.name));
}

export function shouldUseToolSearch(toolCount: number): boolean {
  return toolCount > 20;
}

export const TOOL_SEARCH_SPEC: ToolSpec = {
  name: 'tool_search',
  description: 'Search deferred tool schemas when the catalog is large. Use before invoking a rare MCP tool.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const match = name.match(/^mcp__([^_]+)__(.+)$/);
  if (!match?.[1] || !match[2]) return null;
  return { server: match[1], tool: match[2] };
}

/**
 * MCP transport is not wired yet. Root Cause vs Logic: this used to answer "accepted" without
 * calling anything, so the model believed an external tool had run. It now fails honestly.
 */
export async function invokeMcpTool(_config: McpConfig, server: string, tool: string, _args: unknown): Promise<string> {
  throw new Error(`MCP tool ${server}/${tool || 'invoke'} cannot run: MCP transport is not available in Codoptic yet.`);
}

/**
 * Tools the model is offered. Root Cause vs Logic: once the catalog passed 20 entries this kept
 * only the first 8 built-in tools, so every Code run lost edit_file, run_command and the rest.
 * Built-in tools are never trimmed; only overflow MCP tools are deferred behind tool_search.
 */
export function resolveExposedToolSpecs(base: ToolSpec[], mcp: ToolSpec[]): ToolSpec[] {
  if (mcp.length <= 8) return [...base, ...mcp];
  const withSearch = base.some((spec) => spec.name === TOOL_SEARCH_SPEC.name) ? base : [...base, TOOL_SEARCH_SPEC];
  return [...withSearch, ...mcp.slice(0, 8)];
}
