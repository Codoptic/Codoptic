import { NextResponse } from 'next/server';
import { z } from 'zod';
import { listBranches, switchBranch } from '@/lib/code-space/runtime/gitBranches';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Body = z
  .object({
    rootPath: z.string().min(1).max(4096),
    /** Left out, the call only lists. */
    switchTo: z.string().min(1).max(200).optional(),
    create: z.boolean().optional(),
  })
  .strict();

/** The branches of a project, and switching between them. */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  try {
    if (parsed.data.switchTo) await switchBranch(guarded.resolved, parsed.data.switchTo, parsed.data.create === true);
    return NextResponse.json({ branches: await listBranches(guarded.resolved) });
  } catch (error) {
    return publicErrorResponse(error, 'The branches could not be read.');
  }
}
