import { jobView } from '@/lib/media/jobView';
import { picturesDeps } from '@/lib/media/deps';
import { approveAndStart } from '@/lib/pictureDelivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/** The person's yes to a paid picture. Only the cost shown on the line is approved; the picture is then made in the background. */
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!ID.test(id)) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  const deps = await picturesDeps();
  try {
    const job = await approveAndStart(deps, id);
    return Response.json({ job: jobView(job, Date.now()) });
  } catch (error) {
    return Response.json({ error: { message: error instanceof Error ? error.message : 'The picture could not be approved.' } }, { status: 400 });
  }
}
