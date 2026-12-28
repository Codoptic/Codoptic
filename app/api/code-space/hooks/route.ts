import { NextResponse } from 'next/server';
import { guardPath } from '@/lib/security/pathGuard';
import { listedHooks, loadUserHooks, unrunHookEvents } from '@/lib/code-space/runtime/userHooks';
import { ProjectManager } from '@/lib/code-space/runtime/projectManager';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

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

/** The hooks this project has, for `/hooks`. Listing them does not run them. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const located = await projectRootOf(url.searchParams.get('root') ?? '', url.searchParams.get('projectId') ?? '');
  if ('error' in located) return located.error;
  try {
    const loaded = await loadUserHooks(located.root);
    return NextResponse.json({
      hooks: listedHooks(loaded),
      trusted: loaded.pinned?.trusted === true,
      problem: loaded.pinned?.problem ?? null,
      unrun: unrunHookEvents(loaded),
    });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not read the hooks.').message }, { status: 500 });
  }
}
