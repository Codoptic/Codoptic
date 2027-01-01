import { JobBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID, readProject } from '@/lib/costudio/store';
import { jobQueue } from '@/lib/costudio/service';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** The film's jobs: each still, film or clip, with its state and its one plain line. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  return Response.json({ jobs: (await jobQueue()).list(id) });
}

/** Starts a still of a shot, a clip of a shot, or the film itself, or stops a job. A paid route never starts from here. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = JobBody.safeParse(read.value);
  if (!parsed.success) return badRequest(parsed.error);
  const queue = await jobQueue();
  if ('stop' in parsed.data) {
    const job = queue.get(parsed.data.stop);
    if (!job || job.project !== id) return notFound('There is no such job.');
    await queue.stop(job.id);
    return Response.json({ job: queue.get(job.id) });
  }
  const film = await readProject(id);
  if (!film) return notFound();
  const wanted = parsed.data;
  const job = wanted.kind === 'film'
    ? await queue.enqueue('film', id, { format: wanted.format, draft: wanted.draft, by: 'person' })
    : wanted.kind === 'clip'
      ? await queue.enqueue('clip', id, { shot: wanted.shot, format: wanted.format, parts: wanted.parts, by: 'person' })
      : await queue.enqueue('still', id, { shot: wanted.shot, format: wanted.format, by: 'person' });
  if ('error' in job) return Response.json({ error: job.error }, { status: 422 });
  return Response.json({ job }, { status: 202 });
}
