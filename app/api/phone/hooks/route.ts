import { listedHooks, loadUserHooks, unrunHookEvents } from '@/lib/code-space/runtime/userHooks';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The hooks of one phone project. Listing them does not run them. The phone names the project by id. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const projectId = new URL(req.url).searchParams.get('projectId') ?? '';
  const project = await projectOf(projectId);
  if (!project) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
  try {
    const loaded = await loadUserHooks(project.root);
    return Response.json({
      hooks: listedHooks(loaded),
      trusted: loaded.pinned?.trusted === true,
      problem: loaded.pinned?.problem ?? null,
      unrun: unrunHookEvents(loaded),
    });
  } catch {
    return Response.json({ error: 'Could not read the hooks.' }, { status: 500 });
  }
}
