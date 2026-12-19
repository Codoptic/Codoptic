import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';
import {
  approveForSession,
  claimApprovalDecision,
  getParkedToolCall,
  releaseApprovalDecision,
  resolveApproval,
  sessionApprovalKey,
} from '@/lib/code-space/runtime/pendingToolApproval';
import { applyMemoryProposal } from '@/lib/code-space/runtime/memoryManager';
import { projectRootForRun } from '@/lib/code-space/runtime/approvalRoots';
import { addAllowRule } from '@/lib/code-space/runtime/permissionRules';
import { answerWorkspaceTrust, isTrustPrompt } from '@/lib/code-space/runtime/trustPrompt';
import { answerMcpServerApproval, isMcpApprovalPrompt } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ scope: z.enum(['once', 'session', 'always']).optional() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ toolCallId: string }> }) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const scope = body.data.scope ?? 'once';

  const store = getCodeSpaceStore();
  const data = await store.read();
  const toolCall = data.toolCalls.find((item) => item.id === params.toolCallId);
  const parked = getParkedToolCall(params.toolCallId);
  if (!toolCall && !parked) return NextResponse.json({ error: 'Tool call not found' }, { status: 404 });

  // Claim before any effect: a second answer, or an answer to a call that is no longer waiting, is refused (audit API-5).
  const claim = claimApprovalDecision(params.toolCallId);
  if (!claim.ok) {
    const message =
      claim.reason === 'already_answered'
        ? 'This approval was already answered.'
        : 'This tool call is no longer waiting for approval.';
    return NextResponse.json({ error: message }, { status: 409 });
  }

  try {
    // The trust question for a workspace's instruction files is answered here, and runs no tool (audit SK-1).
    if (isTrustPrompt(parked?.name ?? '')) {
      const trusted = await answerWorkspaceTrust(params.toolCallId, 'approved');
      return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, trusted });
    }
    // An MCP server approval is answered here too, and never runs a tool. It is re-checked against the configuration (MCP audit F24).
    if (isMcpApprovalPrompt(parked?.name ?? '')) {
      const answer = await answerMcpServerApproval(params.toolCallId, 'approved');
      return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, approved: answer.ok, reason: answer.ok ? undefined : answer.reason });
    }
    const runId = toolCall?.runId ?? parked?.runId ?? '';
    if (toolCall) {
      const updated = { ...toolCall, approvalStatus: 'approved' as const, updatedAt: Date.now() };
      await store.upsert('toolCalls', updated);
    }
    if (parked) {
      // Only an explicit "approve for this run" covers later identical calls; a plain approve is once.
      if (scope === 'always') {
        // The rule comes from the server's own record of the call, never from the request, and only when an allow rule
        // would lift this approval (it is set at park time).
        const root = projectRootForRun(data, runId);
        if (!parked.suggestedRule || !root) {
          releaseApprovalDecision(params.toolCallId);
          return NextResponse.json({ error: 'Always allow is not available for this action. Approve it once instead.' }, { status: 400 });
        }
        await addAllowRule(root, parked.suggestedRule);
      }
      if (scope === 'session' || scope === 'always') approveForSession(sessionApprovalKey(parked.name, parked.input, parked.runId));
      if (parked.name === 'propose_memory_update') {
        // The memory root comes from the server's project record, never from the call's input (audit H2).
        const root = projectRootForRun(data, runId) ?? '';
        if (root) {
          await applyMemoryProposal(root, {
            path: String(parked.input.path ?? ''),
            content: String(parked.input.content ?? ''),
            reason: String(parked.input.reason ?? 'approved memory proposal'),
          });
        }
      }
    }
    const resumed = resolveApproval(params.toolCallId, 'approved');
    await getEventStore().emit({ type: 'tool.approved', runId, payload: { toolCallId: params.toolCallId, resumed } });
    return NextResponse.json({ toolCallId: params.toolCallId, resumed });
  } catch (error) {
    // The answer did not take effect, so the user may answer again.
    releaseApprovalDecision(params.toolCallId);
    throw error;
  }
}
