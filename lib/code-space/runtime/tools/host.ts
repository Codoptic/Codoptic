import type { ToolCall } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { ToolRegistry } from '../toolRegistry';
import type { FreeRouterToolHost } from '../freeRouterTools';
import type { CodeAgentContext, ToolExecutionResult } from './context';

/** What the per-domain tool modules need from the executor: policy and approval parking. */
export interface ToolHost {
  readonly registry: ToolRegistry;
  readonly freeRouterHost: FreeRouterToolHost;
  decide(
    registryToolName: string,
    autonomy: AutonomyLevel,
  ): ReturnType<import('../permissionManager').PermissionManager['decide']>;
  parkApproval(
    call: ToolCall,
    ctx: CodeAgentContext,
    name: string,
    reason: string,
    /** `everyTime`: asked for each call, whatever was allowed before; the answer covers this one only. */
    options?: { everyTime?: boolean },
  ): Promise<ToolExecutionResult | null>;
}
