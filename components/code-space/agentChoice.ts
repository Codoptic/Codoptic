import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

/** The other agent a conversation uses. Undefined means Codoptic's own agent. */
export type AgentChoice = NonNullable<CodeSpaceAgentSession['agent']>;

/** The `agent` field of a run request. Another agent works in Code mode only: Ask and Plan send none, so Codoptic answers. */
export function agentRequestField(mode: CodeSpaceAgentMode, agent: AgentChoice | undefined): { agent?: AgentChoice } {
  return mode === 'code' && agent ? { agent } : {};
}
