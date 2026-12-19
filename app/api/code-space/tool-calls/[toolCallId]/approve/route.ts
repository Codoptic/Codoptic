import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';
import { approveForSession, getParkedToolCall, resolveApproval, sessionApprovalKey } from '@/lib/code-space/runtime/pendingToolApproval';
import { applyMemoryProposal } from '@/lib/code-space/runtime/memoryManager';
import { TRUST_TOOL, answerWorkspaceTrust } from '@/lib/code-space/runtime/trustPrompt';

export const runtime = 'nodejs';

const Body = z.object({ scope: z.enum(['once', 'session']).optional() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ toolCallId: string }> }) {
  const params = await paramsPromise;
  // The trust question for a workspace's instruction files is answered here, and runs no tool (audit SK-1).
  const trustPrompt = getParkedToolCall(params.toolCallId);
  if (trustPrompt?.name === TRUST_TOOL) {
    const trusted = await answerWorkspaceTrust(params.toolCallId, 'approved');
    return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, trusted });
  }
  const body = Body.safeParse(await req.json().catch(() => ({})));
  const scope = body.success ? body.data.scope ?? 'once' : 'once';
  const store = getCodeSpaceStore();
  const data = await store.read();
  const toolCall = data.toolCalls.find((item) => item.id === params.toolCallId);
  const parked = getParkedToolCall(params.toolCallId);
  if (!toolCall && !parked) return NextResponse.json({ error: 'Tool call not found' }, { status: 404 });
  const runId = toolCall?.runId ?? parked?.runId ?? '';
  if (toolCall) {
    const updated = { ...toolCall, approvalStatus: 'approved' as const, updatedAt: Date.now() };
    await store.upsert('toolCalls', updated);
  }
  if (parked) {
    // Only an explicit "approve for this run" covers later identical calls; a plain approve is once.
    if (scope === 'session') approveForSession(sessionApprovalKey(parked.name, parked.input, parked.runId));
    if (parked.name === 'propose_memory_update') {
      // Read, do not take: resolveApproval below must still find the parked call to buffer the decision.
      const root = typeof parked.input.root === 'string' ? parked.input.root : '';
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
}

