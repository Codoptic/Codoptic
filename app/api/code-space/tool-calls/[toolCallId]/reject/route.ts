import { NextResponse } from 'next/server';
import { z } from 'zod';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ reason: z.string().max(2_000).optional() });

export async function POST(req: Request, { params }: { params: Promise<{ toolCallId: string }> }) {
  const { toolCallId } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const result = await answerToolCall(toolCallId, { decision: 'rejected', reason: body.data.reason });
  return NextResponse.json(result.body, { status: result.status });
}
