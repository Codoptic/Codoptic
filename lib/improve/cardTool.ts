/**
 * The propose_number_goal tool. The coding agent calls it in an ordinary turn when the person asks to make a
 * number a command prints better. It changes nothing and needs no approval: the card is put into the conversation as a progress
 * line that carries the proposal, and the person presses Start on it. No second model call is made for it.
 */
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext, ToolExecutionResult } from '@/lib/code-space/runtime/tools/context';
import { proposalFromInput, withProjectChecks } from './propose';

/**
 * Offered only in a plain Code-mode turn: not in Ask or Plan mode, not to a helper (one with its own files), and not while a goal
 * or an unattended run (Tic's work runs without a person) is going, because approvalTimeoutMs is set for those.
 */
export function numberGoalOffered(ctx: Pick<CodeAgentContext, 'permissionMode' | 'ownership' | 'isSubagent' | 'approvalTimeoutMs' | 'goesOnByItself'>): boolean {
  if (ctx.permissionMode === 'ask' || ctx.permissionMode === 'plan') return false;
  if (ctx.ownership || ctx.isSubagent) return false;
  if (ctx.approvalTimeoutMs !== undefined || ctx.goesOnByItself) return false;
  return true;
}

export async function proposeNumberGoalTool(ctx: CodeAgentContext, call: ToolCall): Promise<ToolExecutionResult> {
  if (!numberGoalOffered(ctx)) {
    return { content: 'A measure card is not offered in this run. Carry on with the work, or tell the person that a number goal is started from a plain message in Code mode.', isError: true, recoverable: true };
  }
  const input = (call.input ?? {}) as Record<string, unknown>;
  const proposal = proposalFromInput(input);
  if (!proposal) {
    return {
      content: 'The card needs the command that prints the number, how the number is read (ruleKind "line" with a pattern holding one capture group, or "json" with a jsonPath), and direction ("lower" or "higher"). Send the whole call again with those.',
      isError: true,
      recoverable: true,
    };
  }
  await ctx.emit({
    type: 'agent_status',
    status: { id: `status:${ctx.runId}:improve:${call.id}`, title: 'Measure card ready', detail: proposal.reason, status: 'pending', createdAt: Date.now(), improve: withProjectChecks(proposal, ctx.root) },
  });
  return { content: 'The measure card is in front of the person. Nothing has started: it starts only when they press Start. Reply to the person in one sentence.' };
}
