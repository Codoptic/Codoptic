import { NextResponse } from 'next/server';
import { disposePtySession } from '@/lib/code-space/runtime/ptySessionManager';

export const runtime = 'nodejs';

interface RouteContext {
  // Next 15+ delivers route params as a Promise; reading them synchronously yields undefined.
  params: Promise<{ sessionId: string }>;
}

export async function DELETE(_req: Request, context: RouteContext) {
  const { sessionId } = await context.params;
  disposePtySession(sessionId);
  return NextResponse.json({ ok: true });
}
