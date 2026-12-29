import { NextResponse } from 'next/server';
import { z } from 'zod';
import { undoMemoryChange } from '@/lib/code-space/runtime/memoryUndo';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Body = z.object({
  rootPath: z.string().min(1),
  token: z.string().regex(/^[a-f0-9]{32}$/),
});

/**
 * Undoes one memory save or forget inside its window. The server checks the memory still holds what the change left, and the
 * offer only works in the project it was made in. Like the forget route it needs the approval cookie.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.learning);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const result = await undoMemoryChange(guarded.resolved, body.data.token);
    return result.ok ? NextResponse.json({ ok: true, path: result.path }) : NextResponse.json({ error: result.why }, { status: 409 });
  } catch (error) {
    return publicErrorResponse(error, 'The change could not be undone.');
  }
}
