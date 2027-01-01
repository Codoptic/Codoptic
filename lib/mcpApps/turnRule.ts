import type { AutonomyLevel } from '@/lib/code-space/domain';
import { PermissionManager } from '@/lib/code-space/runtime/permissionManager';
import { mcpRegistryTool } from '@/lib/code-space/runtime/mcp/registryTool';
import type { CallPlan } from './policy';

/**
 * A card's call to a server that is not an app on the Plugins page. The decision is the turn's own (PermissionManager.decide on
 * the same registry entry the turn uses), at the access level of the run the card came from. Without that run, the call asks.
 * Server only.
 */
export function planTurnCall(input: { name: string; appVisible: boolean; autonomy: AutonomyLevel | undefined }): CallPlan {
  if (!input.appVisible) return { plan: 'refuse', why: 'this tool is not offered to the app view' };
  if (!input.autonomy) return { plan: 'ask', why: 'the run this card came from is not known, so the call is asked' };
  const decision = new PermissionManager().decide(mcpRegistryTool(input.name, ''), input.autonomy);
  if (decision.permission === 'blocked') return { plan: 'refuse', why: decision.reason };
  if (decision.permission === 'auto') return { plan: 'run' };
  return { plan: 'ask', why: decision.reason };
}
