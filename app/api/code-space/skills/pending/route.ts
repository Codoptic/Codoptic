import { NextResponse } from 'next/server';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { listPendingSkills } from '@/lib/code-space/runtime/skillQuarantine';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/** The skills the agent wrote in this folder that wait for a person's decision (QA pass 3 X-08). Deciding is the sibling route's job. */
export async function GET(req: Request): Promise<Response> {
  const guarded = guardPath(new URL(req.url).searchParams.get('rootPath') ?? '');
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    return NextResponse.json(await listPendingSkills(guarded.resolved));
  } catch (error) {
    return publicErrorResponse(error, 'The pending skills could not be listed.');
  }
}
