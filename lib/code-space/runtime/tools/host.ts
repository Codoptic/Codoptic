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
    options?: { everyTime?: boolean; /** Asked at full access too: mail sent in the person's name, or money spent. Most things asked every time are not. */ always?: boolean; /** The website "allow for this run" would cover. */ site?: string; /** What that covers exactly: one browser and address. */ grant?: string; /** The macOS permission to set up first. */ setup?: 'accessibility' | 'screen'; ownRule?: boolean; /** Something only the person can do on the live screen, in words. Asked whatever the access level. */ yours?: string },
  ): Promise<ToolExecutionResult | null>;
}
