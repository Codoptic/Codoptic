import { projectOf } from '@/lib/remote/actions';
import { pullRequestOf } from '@/lib/remote/projectGit';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The pull request of the project's current branch: `pull` is null when there is none, and `unavailable` says why it cannot be read. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  try {
    return Response.json(await pullRequestOf(project.root));
  } catch (error) {
    console.error('[phone] pull request was not read', error instanceof Error ? error.message : error);
    return Response.json({ pull: null, unavailable: 'The pull request could not be read.' });
  }
}
