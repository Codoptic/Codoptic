import { ChangeBody, badRequest, notFound } from '@/lib/costudio/api';
import { changeProject, readProject, PROJECT_ID } from '@/lib/costudio/store';
import { jobQueue } from '@/lib/costudio/service';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** One film, with its jobs. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const film = await readProject(id);
  if (!film) return notFound();
  const jobs = (await jobQueue()).list(id);
  return Response.json({ film, jobs });
}

/** Applies one list of changes, all or nothing. A revision that is not the film's now is refused with the film as it is. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = ChangeBody.safeParse(read.value);
  if (!parsed.success) return badRequest(parsed.error);
  const result = await changeProject(id, { ...parsed.data, by: 'person' });
  if (result.ok) return Response.json(result);
  const status = result.why === 'stale' ? 409 : result.why === 'gone' ? 404 : result.why === 'busy' ? 503 : 422;
  return Response.json(result, { status });
}
