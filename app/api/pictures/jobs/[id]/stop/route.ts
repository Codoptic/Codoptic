import { jobView } from '@/lib/media/jobView';
import { cancelJob } from '@/lib/media/runner';
import { picturesDeps } from '@/lib/media/deps';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/** Stop: ends the job. For a local picture the program is stopped too, so the making really ends. Nothing is saved for it. */
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!ID.test(id)) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  try {
    const job = await cancelJob(await picturesDeps(), id);
    return Response.json({ job: jobView(job, Date.now()) });
  } catch {
    return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  }
}
