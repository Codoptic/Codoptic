import type { ToolSpec } from '@/lib/agent/providers';

/**
 * Shared MCP helpers. The configuration, the transport and the per-run catalogue live in ./mcp (MCP audit Phase 3).
 * This file keeps only the naming rule and the tool-offer policy, so the executor and the prompt agree on them.
 */

export function shouldUseToolSearch(toolCount: number): boolean {
  return toolCount > 20;
}

export const TOOL_SEARCH_SPEC: ToolSpec = {
  name: 'tool_search',
  description: 'Search deferred tool schemas when the catalog is large. Use before invoking a rare MCP tool.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

/** Splits mcp__<server>__<tool>. The server name has no double underscore, so the first separator ends it. */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const match = name.match(/^mcp__([^_]+)__(.+)$/);
  if (!match?.[1] || !match[2]) return null;
  return { server: match[1], tool: match[2] };
}

/**
 * Tools the model is offered. Built-in tools are never trimmed; overflow MCP tools beyond eight are not offered
 * here, and deferred loading through load_tools arrives in Phase 4.
 */
export function resolveExposedToolSpecs(base: ToolSpec[], mcp: ToolSpec[]): ToolSpec[] {
  if (mcp.length <= 8) return [...base, ...mcp];
  const withSearch = base.some((spec) => spec.name === TOOL_SEARCH_SPEC.name) ? base : [...base, TOOL_SEARCH_SPEC];
  return [...withSearch, ...mcp.slice(0, 8)];
}
