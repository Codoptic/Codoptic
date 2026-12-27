import { projectOf } from '@/lib/remote/actions';
import { diffOf, GitRefusal } from '@/lib/remote/projectGit';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The diff of one file: ?path=&staged=1 for the staged part, or ?commit=&path= for what one commit did to it. Read only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  const query = new URL(req.url).searchParams;
  const path = query.get('path') ?? '';
  if (!path || path.length > 1_000) return Response.json({ error: { message: 'Choose a file.' } }, { status: 400 });
  try {
    return Response.json(await diffOf(project.root, { path, staged: query.get('staged') === '1', commit: query.get('commit') ?? undefined }));
  } catch (error) {
    if (error instanceof GitRefusal) return Response.json({ error: { message: error.message } }, { status: error.status });
    console.error('[phone] diff was not read', error instanceof Error ? error.message : error);
    return Response.json({ error: { message: 'The diff could not be read.' } }, { status: 500 });
  }
}
