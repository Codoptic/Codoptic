import { NextResponse } from 'next/server';
import { guardPath } from '@/lib/security/pathGuard';
import { runProjectReviewEval } from '@/lib/code-space/eval/projectEval';
import { ProjectManager } from '@/lib/code-space/runtime/projectManager';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function projectRootOf(root: string, projectId: string): Promise<{ root: string } | { error: Response }> {
  if (root) {
    const guarded = guardPath(root);
    if (!guarded.ok) return { error: NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 }) };
    return { root: guarded.resolved };
  }
  if (!projectId) return { error: NextResponse.json({ error: 'Open a project first.' }, { status: 400 }) };
  const found = (await new ProjectManager().getProject(projectId))?.rootPath;
  if (!found) return { error: NextResponse.json({ error: 'Open a project first.' }, { status: 400 }) };
  return { root: found };
}

/** Scores this project's review cases from recorded answers. Makes no model call. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const located = await projectRootOf(url.searchParams.get('root') ?? '', url.searchParams.get('projectId') ?? '');
  if ('error' in located) return located.error;
  try {
    const result = await runProjectReviewEval(located.root);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'The review cases could not be scored.').message }, { status: 500 });
  }
}
