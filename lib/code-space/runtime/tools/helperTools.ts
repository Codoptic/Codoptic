import { str } from './shared';
import type { CodeAgentContext, ToolExecutionResult } from './context';
import type { ToolCall } from '@/lib/agent/providers';

/** A helper tells the main agent a question, blocker or finding. The helper keeps working; the note is read at the main agent's next step. */
export function tellMainTool(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.tellMain) return { content: 'Only a helper can tell the main agent something.', isError: true, recoverable: true };
  const files = Array.isArray(call.input.files) ? call.input.files.filter((file): file is string => typeof file === 'string') : undefined;
  const result = ctx.tellMain({ kind: str(call.input.kind).trim(), text: str(call.input.text), files });
  return { content: result.text, isError: !result.ok, recoverable: !result.ok };
}

/** A helper sends another helper of its run a message. Stored in the team mailbox; read at the recipient's next step. */
export function teamMessageTool(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.teamMessage) return { content: 'Only a helper can message another helper.', isError: true, recoverable: true };
  const result = ctx.teamMessage({ to: str(call.input.to).trim(), text: str(call.input.text) });
  return { content: result.text, isError: !result.ok, recoverable: !result.ok };
}

/** A helper takes an open item from the run's task list. Atomic: a second claim of the same item is refused with who holds it. */
export function todoClaimTool(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.todoBoard || !ctx.helperId) return { content: 'The task list is not available to this agent.', isError: true, recoverable: true };
  const result = ctx.todoBoard.claim(str(call.input.id).trim(), ctx.helperId);
  if (!result.ok) return { content: result.reason, isError: true, recoverable: true };
  ctx.teamItem?.(result.item.id, true);
  return { content: `Claimed ${result.item.id}: ${result.item.text}. Mark it done with todo_update when it is finished.\n${ctx.todoBoard.format()}` };
}

/** A helper rewrites only its own claimed item: the text, or done. The rest of the list is the main agent's. */
export function helperTodoUpdate(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  const id = str(call.input.id).trim();
  const item = ctx.todoBoard?.list().find((candidate) => candidate.id === id);
  if (!item) return { content: `Unknown todo ${id}`, isError: true, recoverable: true };
  if (item.owner !== ctx.helperId) return { content: `${id} is not claimed by you. Claim it with todo_claim first.`, isError: true, recoverable: true };
  const updated = ctx.todoBoard?.update(id, {
    text: str(call.input.text) || undefined,
    done: typeof call.input.done === 'boolean' ? call.input.done : undefined,
  });
  if (!updated) return { content: `Unknown todo ${id}`, isError: true, recoverable: true };
  return { content: ctx.todoBoard?.format() || updated.text };
}

/** Only the main agent writes the run's list; a helper claims from it. */
export function helperTodoWriteRefused(): ToolExecutionResult {
  return { content: 'Only the main agent writes the task list. Claim an open item with todo_claim, and update your own item with todo_update.', isError: true, recoverable: true };
}
