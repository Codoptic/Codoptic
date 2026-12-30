import { NextResponse } from 'next/server';
import { z } from 'zod';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { answerFromNotification } from '@/lib/remote/answerFromNotification';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ token: z.string().max(200) });

/**
 * A notification's Approve or Decline button. The token names the approval and the choice; it is single-use and lasts minutes.
 * The answer goes through the same path as an answer given in the app.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ said: 'That button is not valid. Open Codoptic to answer.' }, { status: 400 });
  const out = await answerFromNotification(body.data.token, (toolCallId, choice) =>
    answerToolCall(toolCallId, choice === 'approve' ? { decision: 'approved', scope: 'once' } : { decision: 'rejected' }),
  );
  return NextResponse.json({ said: out.said }, { status: out.status });
}
