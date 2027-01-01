import type { RuntimeToolDefinition } from '../toolRegistry';

/**
 * The registry entry for an MCP tool the turn calls. The turn and the app cards both decide with it (PermissionManager.decide),
 * so a card asks exactly when the turn would. The server's read-only hint does not change the decision: it is only a claim.
 */
export function mcpRegistryTool(name: string, description: string): RuntimeToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    riskLevel: 'high',
    permission: 'approval_required',
    timeoutMs: 60_000,
    retryPolicy: { retries: 0, retryableErrors: [] },
    cancellable: true,
    logPolicy: 'summary',
    secretRedaction: true,
    observationCompression: 'truncate',
  };
}
