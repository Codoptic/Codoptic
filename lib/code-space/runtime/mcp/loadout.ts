/**
 * Which MCP tools a run offers up front (MCP audit Phase 4). Up to this many are loaded at the start; the rest are
 * deferred behind load_tools and tool_search, so a large server does not fill every request with schemas.
 */
export const MCP_PRELOAD_LIMIT = 8;

export function preloadedMcpNames(names: string[]): string[] {
  return names.length <= MCP_PRELOAD_LIMIT ? [...names] : [];
}
