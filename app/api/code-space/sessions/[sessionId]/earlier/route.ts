import { NextResponse } from 'next/server';
import { z } from 'zod';
import { earlierTurns } from '@/lib/code-space/runtime/earlierTurns';
import { loadSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Body = z.object({ root: z.string().min(1).max(4_096), latest: z.string().max(200_000) });

/**
 * The turns of a conversation that came before its latest one, from the agent's saved thread. A conversation the page
 * did not start (a terminal `codoptic exec`, a phone) has only its latest run on the page, so the page adds these.
 * Only the saved thread is read.
 */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.root);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason }, { status: 400 });
  const thread = await loadSessionThread(sessionId, guarded.resolved);
  return NextResponse.json({ turns: thread ? earlierTurns(thread.messages, parsed.data.latest) : [] });
}
