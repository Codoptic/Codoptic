import type { CodeSpaceMessage, ReplyFeedback } from './core';

/**
 * Good and bad marks on a reply are kept in the run's events, so the Mac and the phone show the same mark. A run's mark sits
 * on its last reply, which is the one the phone has always marked.
 */

/** The run a reply belongs to (the run of the message the person sent before it) and whether it is that run's last reply. */
export function replyRunOf(messages: CodeSpaceMessage[], messageId: string): { runId: string; final: boolean } | null {
  const at = messages.findIndex((message) => message.id === messageId);
  if (at < 0 || messages[at]!.role !== 'assistant') return null;
  // The nearest message the person sent decides: one with no run means this reply has none either.
  let runId: string | undefined;
  for (let index = at - 1; index >= 0; index -= 1) {
    const before = messages[index]!;
    if (before.role !== 'user') continue;
    runId = before.metadata?.runId;
    break;
  }
  if (!runId) return null;
  // The reply is final when no later reply comes before the next thing the person sent.
  let final = true;
  for (let index = at + 1; index < messages.length; index += 1) {
    const after = messages[index]!;
    if (after.role === 'user') break;
    if (after.role === 'assistant') final = false;
  }
  return { runId, final };
}

/** The mark a run's events hold: the last one kept, with its reason and time. A clear, or no mark, gives null. */
export function foldReplyMark(events: Array<{ type: string; payload: unknown; createdAt: number }>): ReplyFeedback | null {
  let mark: ReplyFeedback | null = null;
  for (const event of events) {
    if (event.type !== 'reply.feedback') continue;
    const payload = (event.payload ?? {}) as { rating?: unknown; reason?: unknown };
    if (payload.rating !== 'good' && payload.rating !== 'bad') {
      mark = null;
      continue;
    }
    const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : undefined;
    mark = { rating: payload.rating, ...(payload.rating === 'bad' && reason ? { reason } : {}), at: event.createdAt };
  }
  return mark;
}
