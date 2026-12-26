import { type ToolCall } from '@/lib/agent/providers';
import { CodeAgentContext, ToolExecutionResult } from './context';
import type { ToolHost } from './host';

/** declare_work: the run's kind of work, requirements (when the plan has none), and the reproduction command. */
export function declareWork(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.work) return { content: 'declare_work is not available in this mode.', isError: true, recoverable: true };
  const content = ctx.work.declare(call.input);
  void ctx.emit({ type: 'coverage_updated', contract: ctx.work.contract });
  return { content };
}

/** mark_requirement: a requirement met with evidence the run proves, or not applicable with a reason. */
export function markRequirement(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.work) return { content: 'mark_requirement is not available in this mode.', isError: true, recoverable: true };
  const result = ctx.work.mark(call.input);
  // Several ids in one call are judged one by one, so some may be met although the call as a whole is refused.
  void ctx.emit({ type: 'coverage_updated', contract: ctx.work.contract });
  if (!result.ok) return { content: result.error, isError: true, recoverable: true };
  const open = ctx.work.contract.requirements.filter((item) => item.status === 'open').map((item) => item.id);
  return { content: `${result.message}${open.length ? ` Still open: ${open.join(', ')}.` : ' All requirements are met or not applicable.'}` };
}
