import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';
import {
  claimApprovalDecision,
  getParkedToolCall,
  releaseApprovalDecision,
  resolveApproval,
} from '@/lib/code-space/runtime/pendingToolApproval';
import { answerWorkspaceTrust, isTrustPrompt } from '@/lib/code-space/runtime/trustPrompt';
import { answerMcpServerApproval, isMcpApprovalPrompt } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ reason: z.string().max(2_000).optional() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ toolCallId: string }> }) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const store = getCodeSpaceStore();
  const data = await store.read();
  const toolCall = data.toolCalls.find((item) => item.id === params.toolCallId);
  const parked = getParkedToolCall(params.toolCallId);
  // Parked calls live only in memory; reject them even when the store has no record.
  if (!toolCall && !parked) return NextResponse.json({ error: 'Tool call not found' }, { status: 404 });

  const claim = claimApprovalDecision(params.toolCallId);
  if (!claim.ok) {
    const message =
      claim.reason === 'already_answered'
        ? 'This approval was already answered.'
        : 'This tool call is no longer waiting for approval.';
    return NextResponse.json({ error: message }, { status: 409 });
  }

  try {
    if (isTrustPrompt(parked?.name ?? '')) {
      await answerWorkspaceTrust(params.toolCallId, 'rejected');
      return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, trusted: false });
    }
    if (isMcpApprovalPrompt(parked?.name ?? '')) {
      await answerMcpServerApproval(params.toolCallId, 'rejected');
      return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, approved: false });
    }
    const updated = toolCall
      ? { ...toolCall, approvalStatus: 'rejected' as const, error: parsed.data.reason, updatedAt: Date.now() }
      : null;
    if (updated) await store.upsert('toolCalls', updated);
    const resumed = resolveApproval(params.toolCallId, 'rejected');
    const runId = updated?.runId ?? parked?.runId ?? '';
    await getEventStore().emit({ type: 'tool.rejected', runId, payload: { toolCallId: params.toolCallId, reason: parsed.data.reason, resumed } });
    return NextResponse.json({ toolCall: updated, toolCallId: params.toolCallId, resumed });
  } catch (error) {
    releaseApprovalDecision(params.toolCallId);
    throw error;
  }
}
