import { jobView } from '@/lib/media/jobView';
import { requireJob } from '@/lib/media/runner';
import { picturesDeps } from '@/lib/media/deps';
import { retryInBackground, tryAgain } from '@/lib/pictureDelivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/**
 * Try again: answers at once with the new job. A cut-off free or local picture is tried again as it was; any other is made again
 * from the same words, in the same place. A paid picture comes back waiting for a yes, and nothing is sent until approved.
 */
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!ID.test(id)) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  const deps = await picturesDeps();
  try {
    const previous = await requireJob(deps, id);
    if (previous.status === 'interrupted') {
      const job = await retryInBackground(deps, id);
      return Response.json({ job: jobView(job, Date.now()) });
    }
    const { job, needsApproval } = await tryAgain(deps, previous);
    return Response.json({ job: jobView(job, Date.now()), needsApproval });
  } catch (error) {
    return Response.json({ error: { message: error instanceof Error ? error.message : 'The picture could not be tried again.' } }, { status: 400 });
  }
}
