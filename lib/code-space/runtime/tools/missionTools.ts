import type { ToolCall } from '@/lib/agent/providers';
import { clipEntry, updateMission } from '../missionStore';
import type { CodeAgentContext } from './context';
import type { ToolExecutionResult } from '../toolExecutor';

const KINDS = ['decision', 'open_question', 'resolved'] as const;

/**
 * Lets the model write what it settled, and what is still unanswered, into the mission record. The record is what a
 * compaction and a restart read back, so a decision recorded here survives both. It writes to the project's state
 * folder, not to the repository; plan and ask mode never reach it (the executor keeps them to read-only tools).
 */
export async function recordDecision(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const kind = String(call.input.kind ?? '');
  const text = clipEntry(String(call.input.text ?? ''));
  if (!KINDS.includes(kind as (typeof KINDS)[number])) {
    return { content: 'record_decision needs kind: "decision", "open_question" or "resolved".', isError: true, recoverable: true };
  }
  if (!text) return { content: 'record_decision needs non-empty text.', isError: true, recoverable: true };
  if (!ctx.sessionId) return { content: 'There is no session to hold a mission record for this run, so nothing was recorded.', isError: true, recoverable: true };
  let resolved = 0;
  await updateMission(ctx.root, ctx.sessionId, (mission) => {
    if (kind === 'decision') {
      if (!mission.decisions.includes(text)) mission.decisions.push(text);
    } else if (kind === 'open_question') {
      if (!mission.openQuestions.includes(text)) mission.openQuestions.push(text);
    } else {
      const needle = text.toLowerCase();
      const kept = mission.openQuestions.filter((question) => !question.toLowerCase().includes(needle));
      resolved = mission.openQuestions.length - kept.length;
      mission.openQuestions = kept;
    }
  });
  if (kind === 'resolved') return { content: resolved ? `Resolved ${resolved} open question${resolved === 1 ? '' : 's'}.` : 'No open question matched that text.' };
  return { content: kind === 'decision' ? 'Decision recorded in the mission record.' : 'Open question recorded in the mission record.' };
}
