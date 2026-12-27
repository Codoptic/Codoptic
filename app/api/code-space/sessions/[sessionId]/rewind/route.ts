import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { rewindConversation } from '@/lib/code-space/runtime/conversationRewind';
import { projectForRun } from '@/lib/code-space/runtime/snapshots/runProject';

export const runtime = 'nodejs';

const Body = z.object({
  /** Which user message to rewind to, counted the way the run request counts them (1-based). */
  ordinal: z.number().int().min(1).max(100_000),
});

/**
 * Rewinds a conversation to just before one of its messages, with the files of the project put back as they were then. The
 * files come from the snapshot the run that answered the message took; the outcome says plainly when that is not on disk.
 */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  try {
    const outcome = await rewindConversation({
      sessionId,
      ordinal: parsed.data.ordinal,
      rootOf: async (runId) => (await projectForRun(runId))?.rootPath,
    });
    return NextResponse.json(outcome, { status: outcome.ok ? 200 : 409 });
  } catch {
    return NextResponse.json({ ok: false, reason: 'Going back did not finish. Check the files and the conversation before you go on.' }, { status: 500 });
  }
}
