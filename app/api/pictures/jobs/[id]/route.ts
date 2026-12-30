import { jobView } from '@/lib/media/jobView';
import { requireJob } from '@/lib/media/runner';
import { picturesDeps } from '@/lib/media/deps';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/** The line's state for one picture job. Reading it changes nothing. */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!ID.test(id)) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  const deps = await picturesDeps();
  try {
    const job = await requireJob(deps, id);
    return Response.json({ job: jobView(job, Date.now()) });
  } catch {
    return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  }
}
