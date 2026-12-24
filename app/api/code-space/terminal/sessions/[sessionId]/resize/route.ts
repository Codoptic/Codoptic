import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resizePtySession } from '@/lib/code-space/runtime/ptySessionManager';

const Body = z.object({
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
});

export const runtime = 'nodejs';

interface RouteContext {
  // Next 15+ delivers route params as a Promise; reading them synchronously yields undefined.
  params: Promise<{ sessionId: string }>;
}

export async function POST(req: Request, context: RouteContext) {
  const { sessionId } = await context.params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const ok = resizePtySession(sessionId, parsed.data.cols, parsed.data.rows);
  if (!ok) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
