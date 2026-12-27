import { phoneBranches } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The branches of one of the phone's projects, read only. The project is named by its id, never by a path. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const project = new URL(req.url).searchParams.get('project') ?? '';
  if (!project || project.length > 64) return Response.json({ error: { message: 'Choose a project.' } }, { status: 400 });
  try {
    const branches = await phoneBranches(project);
    return branches ? Response.json({ branches }) : Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  } catch (error) {
    console.error('[phone] branches were not read', error instanceof Error ? error.message : error);
    return Response.json({ error: { message: 'The branches could not be read.' } }, { status: 500 });
  }
}
