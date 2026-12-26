import { NextResponse } from 'next/server';
import { branchPullRequest, projectDetails } from '@/lib/code-space/runtime/projectDetails';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What the Details panel shows of a project. `?pull=1` answers with its branch's pull request only, as that asks GitHub. */
export async function GET(req: Request): Promise<Response> {
  const query = new URL(req.url).searchParams;
  const guarded = guardPath(query.get('rootPath') ?? '');
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  try {
    return NextResponse.json(query.get('pull') ? { pull: await branchPullRequest(guarded.resolved) } : await projectDetails(guarded.resolved));
  } catch (error) {
    return publicErrorResponse(error, 'The project details could not be read.');
  }
}
