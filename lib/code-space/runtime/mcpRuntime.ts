/**
 * Shared MCP helpers. The configuration, the transport and the per-run catalogue live in ./mcp (MCP audit Phase 3).
 * This file keeps only the naming rule and the tool-offer policy, so the executor and the prompt agree on them.
 */

export function shouldUseToolSearch(toolCount: number): boolean {
  return toolCount > 20;
}

/** Splits mcp__<server>__<tool>. The server name has no double underscore, so the first separator ends it. */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const match = name.match(/^mcp__([^_]+)__(.+)$/);
  if (!match?.[1] || !match[2]) return null;
  return { server: match[1], tool: match[2] };
}
