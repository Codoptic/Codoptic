import { namedByRequest, type AppWords, type RankableTool } from './toolRank';

/**
 * Which MCP tools a run offers up front (MCP audit Phase 4). Up to this many are loaded at the start; the rest are
 * deferred behind load_tools and tool_search, so a large server does not fill every request with schemas.
 */
export const MCP_PRELOAD_LIMIT = 8;

export function preloadedMcpNames(names: string[]): string[] {
  return names.length <= MCP_PRELOAD_LIMIT ? [...names] : [];
}

/**
 * tool_search is offered whenever some MCP tool is deferred. The prompt tells the model to find its tools with tool_search, and it
 * could not, while the names were listed without it (V5_E point 1). Nothing deferred: it is not offered, as before.
 */
export function withToolSearch(loaded: ReadonlySet<string>, deferred: readonly string[]): Set<string> {
  const next = new Set(loaded);
  if (deferred.length > 0) next.add('tool_search');
  return next;
}

/** Most tools the person's request names that are offered from the start of a run, so the model need not search for them. */
export const REQUESTED_MCP_LIMIT = 6;

/** The deferred tools the request names, up to the limit, best first (V5_E point 1). Empty for a request that names none. */
export function requestedMcpNames(tools: readonly RankableTool[], request: string, apps: ReadonlyMap<string, AppWords>, limit = REQUESTED_MCP_LIMIT): string[] {
  return namedByRequest(tools, request, apps).slice(0, limit).map((tool) => tool.name);
}
