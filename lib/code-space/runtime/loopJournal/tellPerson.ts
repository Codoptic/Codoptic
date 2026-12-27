import type { ToolCall } from '@/lib/agent/providers';
import { alertPerson } from '@/lib/alerts/service';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { str } from '../tools/shared';

const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });

/**
 * `tell_person`: a short note to the person through the alert channels (the Mac, the phone, email as they set them). A note goes
 * once: the same text is not sent twice for a run, and secrets are removed before it leaves.
 */
export async function tellPersonTool(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  if (ctx.isSubagent) return refuse('A helper does not write to the person. Report to the agent that started you.');
  // Models often send the note as `text` (twice in two live runs): the meaning is plain.
  const message = (str(call.input.message) || str(call.input.text)).trim();
  if (!message) return refuse('Say in message what the person needs to know, in a sentence or two.');
  const urgency = call.input.urgency === 'urgent' ? 'urgent' : 'normal';
  const sent = await alertPerson(ctx.runId, message, urgency);
  if (sent === 'sent') return { content: `Told the person (${urgency}).` };
  if (sent === 'repeat') return { content: 'Not sent again: that exact note was already sent for this run. Say something new, or carry on.' };
  return refuse('Nothing was sent: this run is not on record.');
}
