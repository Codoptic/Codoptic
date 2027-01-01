import { NextResponse } from 'next/server';
import { z } from 'zod';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { TERMINAL_APPROVAL_HEADER } from '@/lib/security/terminalApproval';

export const runtime = 'nodejs';

const Body = z.object({ scope: z.enum(['once', 'session', 'always']).optional(), values: z.record(z.string().max(200), z.unknown()).optional() });

export async function POST(req: Request, { params }: { params: Promise<{ toolCallId: string }> }) {
  const { toolCallId } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const result = await answerToolCall(toolCallId, { decision: 'approved', scope: body.data.scope ?? 'once', ...(body.data.values ? { values: body.data.values } : {}) }, req.headers.has(TERMINAL_APPROVAL_HEADER) ? 'terminal' : 'person');
  return NextResponse.json(result.body, { status: result.status });
}
