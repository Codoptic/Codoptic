import { NextResponse } from 'next/server';
import { z } from 'zod';
import { forgetMemory } from '@/lib/code-space/runtime/memoryUndo';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Body = z.object({
  op: z.literal('forget'),
  rootPath: z.string().min(1),
  path: z.string().min(1).max(300),
});

/**
 * Forgets one project memory and returns an Undo for a short while. Like the lesson routes it needs the approval cookie
 * (lib/security/approvalAuthority.ts), so the agent's own shell cannot remove a memory. Errors never name a file path.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.learning);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const result = await forgetMemory(guarded.resolved, body.data.path);
    return result.ok ? NextResponse.json({ ok: true, undo: result.undo }) : NextResponse.json({ error: result.why }, { status: 409 });
  } catch (error) {
    return publicErrorResponse(error, 'The memory could not be forgotten.');
  }
}
