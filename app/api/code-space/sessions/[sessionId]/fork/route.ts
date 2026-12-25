import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { forkSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';

export const runtime = 'nodejs';

const Body = z.object({
  targetSessionId: z.string().min(1).max(200),
  /** Which user message the fork starts from, counted the way the run request counts them (1-based). */
  ordinal: z.number().int().min(1).max(100_000),
  /** Keep the answer to that message too (a branch from an assistant reply). */
  includeReply: z.boolean(),
});

/**
 * Copy the agent's saved thread into a new conversation, cut at one message. Only the saved thread is
 * read and written: no project file is touched, and the original conversation is left as it was.
 */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  if (parsed.data.targetSessionId === sessionId) return NextResponse.json({ error: 'A branch needs its own conversation id' }, { status: 400 });
  try {
    const result = await forkSessionThread({
      sourceSessionId: sessionId,
      targetSessionId: parsed.data.targetSessionId,
      ordinal: parsed.data.ordinal,
      includeReply: parsed.data.includeReply,
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: 'The conversation memory could not be copied.' }, { status: 500 });
  }
}
