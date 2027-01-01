import type { ToolCall } from '@/lib/agent/providers';
import { clipEntry, updateMission } from '../missionStore';
import type { CodeAgentContext } from './context';
import type { ToolExecutionResult } from '../toolExecutor';

const MISSION_ACTIONS = ['show', 'start', 'done_when', 'check', 'out_of_scope', 'found', 'done', 'drop'] as const;

/** Lets the agent read what its goal is held to and add to it. Nothing here removes or loosens: that is the person's. */
export async function missionTool(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });
  const action = String(call.input.do ?? '') as (typeof MISSION_ACTIONS)[number];
  const text = String(call.input.text ?? '').trim();
  if (ctx.isSubagent) return refuse('The mission belongs to the agent that started you. Report what you found to it.');
  if (!MISSION_ACTIONS.includes(action)) return refuse(`mission needs do: one of ${MISSION_ACTIONS.join(', ')}.`);
  if (action === 'start') {
    if (ctx.mission) return refuse('This run already has a mission. Add to it with done_when, check or found.');
    if (!ctx.startMission) return refuse('A mission cannot be started in this run. Do the work as it is.');
    const doneWhen = Array.isArray(call.input.done_when) ? call.input.done_when.map((item) => String(item).trim()).filter(Boolean) : [];
    if (!text || !doneWhen.length) return refuse('To start a mission give its goal in the person\'s words as "text", and "done_when": what must be true at the end, one entry each.');
    return { content: await ctx.startMission(text, doneWhen) };
  }
  if (!ctx.mission) return refuse('This run has no mission. For work that will take many rounds, start one with do "start".');
  if (action === 'show') return { content: await ctx.mission.text() };
  if (!text) return refuse('mission needs "text".');
  const outcome = await ctx.mission.update({ do: action, text, why: String(call.input.why ?? '') });
  return outcome.ok ? { content: outcome.text } : refuse(outcome.text);
}

const KINDS = ['decision', 'open_question', 'resolved'] as const;
/** The form record_decision asks for a turned-down approach in: "Rejected: <approach> because <reason>" (W1 point 6). */
const REJECTED = /^rejected:\s*(.+?)\s+because\s+(.+)$/i;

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
      // Kept apart as well, so the block lists each approach ruled out with its reason, and a later round does not go back to it.
      const rejected = REJECTED.exec(text);
      if (rejected) {
        const approach = rejected[1]!.trim();
        mission.ruledOut = [...(mission.ruledOut ?? []).filter((item) => item.approach !== approach), { approach, reason: rejected[2]!.trim() }];
      }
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
