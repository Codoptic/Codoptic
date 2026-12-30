import { jobView } from '@/lib/media/jobView';
import { planImage, startIfFree } from '@/lib/media/service';
import { requireJob, retryJob } from '@/lib/media/runner';
import { picturesDeps } from '@/lib/media/deps';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/**
 * Try again: a cut-off free or local picture is tried again as it was; any other finished picture is made again from the same
 * words, which gives a new picture because no seed is kept. A paid picture is never sent again without a new approval.
 */
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!ID.test(id)) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  const deps = await picturesDeps();
  try {
    const job = await requireJob(deps, id);
    if (job.status === 'interrupted') {
      const again = await retryJob(deps, id);
      return Response.json({ job: jobView(again, Date.now()) });
    }
    const planned = await planImage({ prompt: job.prompt, op: job.op, count: job.count, size: job.size, format: job.format, model: job.model }, job.owner, deps);
    if (!planned.ok) return Response.json({ error: { message: planned.error } }, { status: 400 });
    const started = await startIfFree(planned.planned, deps);
    return Response.json({ job: jobView(started, Date.now()), needsApproval: planned.planned.route.needsApproval });
  } catch (error) {
    return Response.json({ error: { message: error instanceof Error ? error.message : 'The picture could not be tried again.' } }, { status: 400 });
  }
}
