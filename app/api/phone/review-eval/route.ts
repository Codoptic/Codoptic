import { runProjectReviewEval } from '@/lib/code-space/eval/projectEval';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Scores one phone project's review cases. The phone names the project by id. Makes no model call. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const projectId = new URL(req.url).searchParams.get('projectId') ?? '';
  const project = await projectOf(projectId);
  if (!project) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
  try {
    return Response.json(await runProjectReviewEval(project.root));
  } catch {
    return Response.json({ error: 'The review cases could not be scored.' }, { status: 500 });
  }
}
