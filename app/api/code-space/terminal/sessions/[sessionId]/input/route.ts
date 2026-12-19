import { NextResponse } from 'next/server';
import { z } from 'zod';
import { writePtySession } from '@/lib/code-space/runtime/ptySessionManager';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

const Body = z.object({
  data: z.string(),
});

export const runtime = 'nodejs';

interface RouteContext {
  // Next 15+ delivers route params as a Promise; reading them synchronously yields undefined.
  params: Promise<{ sessionId: string }>;
}

export async function POST(req: Request, context: RouteContext) {
  const { sessionId } = await context.params;
  // Terminal input is small; a body past the cap is refused before it is read whole (audit API-9).
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const ok = writePtySession(sessionId, parsed.data.data);
  if (!ok) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
