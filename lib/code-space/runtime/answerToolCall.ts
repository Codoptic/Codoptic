import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';
import { allowSite } from '@/lib/browser-bridge/session';
import { projectRootForRun } from './approvalRoots';
import { answerMcpServerApproval, isMcpApprovalPrompt } from './mcp/approvalPrompt';
import { isServerQuestion, recordQuestionAnswer } from './mcp/serverQuestion';
import { applyMemoryProposal } from './memoryManager';
import { approveForSession, claimApprovalDecision, getParkedToolCall, isAwaitingAnswer, recordRejectionReason, releaseApprovalDecision, resolveApproval, sessionApprovalKey } from './pendingToolApproval';
import { addAllowRule } from './permissionRules';
import { answerWorkspaceTrust, isTrustPrompt } from './trustPrompt';

export type ToolCallAnswer = { decision: 'approved'; scope: 'once' | 'session' | 'always'; values?: Record<string, unknown> } | { decision: 'rejected'; reason?: string };
export interface AnswerResult {
  status: 200 | 400 | 404 | 409;
  body: Record<string, unknown>;
}

/**
 * Applies a person's answer to one waiting tool call. The page's approve and reject buttons and an answer sent by email
 * (lib/alerts) all come here, so an answer has the same effect and is taken only once, wherever it was given.
 */
export async function answerToolCall(toolCallId: string, answer: ToolCallAnswer, from: 'person' | 'terminal' = 'person'): Promise<AnswerResult> {
  const store = getCodeSpaceStore();
  const parked = getParkedToolCall(toolCallId);
  const data = await store.read();
  // A record of another run that happens to share the id is never the one answered (audit F-14).
  const toolCall = data.toolCalls.find((item) => item.id === toolCallId && (!parked || item.runId === parked.runId));
  // Parked calls live only in memory, so one can be answered even when the store has no record of it.
  if (!toolCall && !parked) return { status: 404, body: { error: 'Tool call not found' } };

  // The terminal and editors approve a step, once or for its run. What lasts longer, or has to be set up, is decided in Codoptic:
  // their secret is a file on this Mac, so it never grants a rule, trust in a project or a tool server (V4).
  if (from === 'terminal' && answer.decision === 'approved') {
    const name = parked?.name ?? '';
    if (parked?.setup || isTrustPrompt(name) || isMcpApprovalPrompt(name)) return { status: 400, body: { error: 'This has to be answered in Codoptic on your Mac. From here you can only decline it.' } };
    if (answer.scope === 'always') return { status: 400, body: { error: 'Always allow is set in Codoptic, not from here. Approve it once, or for this run.' } };
  }

  // Claim before any effect: a second answer, or an answer to a call that is no longer waiting, is refused (audit API-5).
  const claim = claimApprovalDecision(toolCallId);
  if (!claim.ok) {
    return { status: 409, body: { error: claim.reason === 'already_answered' ? 'This approval was already answered.' : 'This tool call is no longer waiting for approval.' } };
  }

  const { decision } = answer;
  const approved = decision === 'approved';
  // The call can stop waiting while an earlier step of this answer is awaited (a stop, a timeout). Then nothing runs, and the record stays as it was.
  const lost = async (): Promise<AnswerResult> => {
    releaseApprovalDecision(toolCallId);
    if (toolCall) await store.upsert('toolCalls', toolCall);
    return { status: 409, body: { error: 'This tool call is no longer waiting for approval.' } };
  };
  try {
    // The trust question for a workspace's instruction files is answered here, and runs no tool (audit SK-1).
    if (isTrustPrompt(parked?.name ?? '')) {
      const trusted = await answerWorkspaceTrust(toolCallId, decision);
      return { status: 200, body: { toolCallId, resumed: false, trusted: approved ? trusted : false } };
    }
    // An MCP server approval is answered here too, and never runs a tool. It is re-checked against the configuration (MCP audit F24).
    if (isMcpApprovalPrompt(parked?.name ?? '')) {
      const result = await answerMcpServerApproval(toolCallId, decision);
      return { status: 200, body: approved ? { toolCallId, resumed: false, approved: result.ok, reason: result.ok ? undefined : result.reason } : { toolCallId, resumed: false, approved: false } };
    }
    // A server's question is answered with values, which are checked against its fields. It never grants a rule or a session approval.
    if (parked && isServerQuestion(parked.name) && approved) {
      // An approval without values (an email reply, or turning Full Access on) is no answer: the question goes on waiting.
      const checked = answer.values ? recordQuestionAnswer(parked, answer.values) : { ok: false as const, reason: 'This is a question from a tool server. Answer it in Codoptic, on your phone or Mac.' };
      if (!checked.ok) {
        releaseApprovalDecision(toolCallId);
        return { status: 400, body: { error: checked.reason } };
      }
      if (toolCall) await store.upsert('toolCalls', { ...toolCall, approvalStatus: 'approved' as const, updatedAt: Date.now() });
      if (!isAwaitingAnswer(toolCallId)) return lost();
      const resumed = resolveApproval(toolCallId, 'approved');
      await getEventStore().emit({ type: 'tool.approved', runId: parked.runId, payload: { toolCallId, resumed } });
      return { status: 200, body: { toolCallId, resumed } };
    }
    const runId = toolCall?.runId ?? parked?.runId ?? '';
    if (answer.decision === 'rejected') {
      const updated = toolCall ? { ...toolCall, approvalStatus: 'rejected' as const, error: answer.reason, updatedAt: Date.now() } : null;
      if (updated) await store.upsert('toolCalls', updated);
      // The reason is handed to the waiting call before it resumes, so the model reads it with the refusal.
      if (answer.reason?.trim()) recordRejectionReason(toolCallId, answer.reason);
      const resumed = resolveApproval(toolCallId, 'rejected');
      await getEventStore().emit({ type: 'tool.rejected', runId, payload: { toolCallId, reason: answer.reason, resumed } });
      return { status: 200, body: { toolCall: updated, toolCallId, resumed } };
    }
    if (toolCall) await store.upsert('toolCalls', { ...toolCall, approvalStatus: 'approved' as const, updatedAt: Date.now() });
    if (parked) {
      // Only an explicit "approve for this run" covers later identical calls; a plain approve is once.
      if (answer.scope === 'always') {
        // The rule comes from the server's own record of the call, never from the request, and only when an allow rule
        // would lift this approval (it is set at park time).
        const root = await projectRootForRun(runId);
        if (!parked.suggestedRule || !root) {
          releaseApprovalDecision(toolCallId);
          return { status: 400, body: { error: 'Always allow is not available for this action. Approve it once instead.' } };
        }
        // The rule is saved only for a call still waiting, so a stopped call leaves no rule behind (audit F-14).
        if (!isAwaitingAnswer(toolCallId)) return lost();
        await addAllowRule(root, parked.suggestedRule);
      }
      if (answer.scope === 'session' && parked.grant) allowSite(parked.runId, parked.grant);
      else if (answer.scope !== 'once') approveForSession(sessionApprovalKey(parked.name, parked.input, parked.runId));
      if (parked.name === 'propose_memory_update') {
        // The memory root comes from the server's project record, never from the call's input (audit H2).
        const root = await projectRootForRun(runId);
        // Said out loud: this once answered "approved" and saved nothing.
        if (!root) {
          releaseApprovalDecision(toolCallId);
          return { status: 409, body: { error: 'The project of this run is not known, so the memory was not saved.' } };
        }
        await applyMemoryProposal(root, {
          path: String(parked.input.path ?? ''),
          content: String(parked.input.content ?? ''),
          reason: String(parked.input.reason ?? 'approved memory proposal'),
        });
      }
    }
    if (!isAwaitingAnswer(toolCallId)) return lost();
    const resumed = resolveApproval(toolCallId, 'approved');
    await getEventStore().emit({ type: 'tool.approved', runId, payload: { toolCallId, resumed } });
    return { status: 200, body: { toolCallId, resumed } };
  } catch (error) {
    // The answer did not take effect, so the person may answer again.
    releaseApprovalDecision(toolCallId);
    throw error;
  }
}
