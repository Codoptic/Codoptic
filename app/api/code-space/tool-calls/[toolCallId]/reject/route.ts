import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';
import { TRUST_TOOL, answerWorkspaceTrust } from '@/lib/code-space/runtime/trustPrompt';
import { getParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';

export const runtime = 'nodejs';

const Body = z.object({ reason: z.string().optional() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ toolCallId: string }> }) {
  const params = await paramsPromise;
  const trustPrompt = getParkedToolCall(params.toolCallId);
  if (trustPrompt?.name === TRUST_TOOL) {
    await answerWorkspaceTrust(params.toolCallId, 'rejected');
    return NextResponse.json({ toolCallId: params.toolCallId, resumed: false, trusted: false });
  }
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const store = getCodeSpaceStore();
  const data = await store.read();
  const toolCall = data.toolCalls.find((item) => item.id === params.toolCallId);
  const { resolveApproval } = await import('@/lib/code-space/runtime/pendingToolApproval');
  const parked = getParkedToolCall(params.toolCallId);
  // Parked calls live only in memory; reject them even when the store has no record.
  if (!toolCall && !parked) return NextResponse.json({ error: 'Tool call not found' }, { status: 404 });
  const updated = toolCall ? { ...toolCall, approvalStatus: 'rejected' as const, error: parsed.data.reason, updatedAt: Date.now() } : null;
  if (updated) await store.upsert('toolCalls', updated);
  const resumed = resolveApproval(params.toolCallId, 'rejected');
  const runId = updated?.runId ?? parked?.runId ?? '';
  await getEventStore().emit({ type: 'tool.rejected', runId, payload: { toolCallId: params.toolCallId, reason: parsed.data.reason, resumed } });
  return NextResponse.json({ toolCall: updated, toolCallId: params.toolCallId, resumed });
}

