import { type ToolCall } from '@/lib/agent/providers';
import { CodeAgentContext, ToolExecutionResult } from './context';
import type { ToolHost } from './host';
import { noChecksAsked } from '../independentTests/skipRule';

/** declare_work: the run's kind of work, requirements (when the plan has none), and the reproduction command. */
export function declareWork(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.work) return { content: 'declare_work is not available in this mode.', isError: true, recoverable: true };
  const content = ctx.work.declare(call.input);
  void ctx.emit({ type: 'coverage_updated', contract: ctx.work.contract });
  return { content };
}

/** mark_requirement: a requirement met with evidence the run proves, or not applicable with a reason. */
export async function markRequirement(host: ToolHost, call: ToolCall, ctx: CodeAgentContext, run: (call: ToolCall) => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
  if (!ctx.work) return { content: 'mark_requirement is not available in this mode.', isError: true, recoverable: true };
  // A cited command that has not run since the last edit is run now, by the same rules as any command. Refused instead, it was sent
  // again with run_command and then cited again: 4 of the 11 marks of one run, two replies each (28 Dec 2026).
  // Asked to run nothing, no command is run here and none is asked for: the requirement is marked not checked, and the person is told.
  const nothingRuns = noChecksAsked(ctx.personSaid);
  let ran = '';
  for (const [at, command] of (nothingRuns ? [] : ctx.work.citedButNotRun(call.input)).entries()) {
    const input = { command, description: 'Check a requirement' };
    const shown = await run({ id: `${call.id}.${at + 1}`, name: 'run_command', input });
    ctx.work.observe('run_command', input, shown, []);
    ran += `Ran it now:\n${shown.content.slice(0, 3_000)}\n\n`;
  }
  const result = ctx.work.mark({ ...call.input, proposing: ctx.autonomy === 'suggest_only', nothingRuns });
  // Several ids in one call are judged one by one, so some may be met although the call as a whole is refused.
  void ctx.emit({ type: 'coverage_updated', contract: ctx.work.contract });
  if (!result.ok) return { content: ran + result.error, isError: true, recoverable: true };
  // A rebuild was green after 1,160 s and proved it again for 280 s: one mark a reply, and the same three checks eight times (28 Dec 2026).
  const open = ctx.work.contract.requirements.filter((item) => item.status === 'open').map((item) => item.id);
  return { content: `${ran}${result.message}${open.length ? ` Still open: ${open.join(', ')}.${open.length > 1 ? ' Mark those that one check proves in one call.' : ''}` : nothingRuns ? ' Nothing is open. If nothing else is left to do, call attempt_completion now. The person asked for nothing to be run, so run no check.' : ' All requirements are met or not applicable. If nothing else is left to do, call attempt_completion now: the project\'s checks are run once more after it, so do not repeat them first.'}` };
}
