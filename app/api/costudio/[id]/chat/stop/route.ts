import { notFound } from '@/lib/costudio/api';
import { stopLive } from '@/lib/costudio/chat';
import { PROJECT_ID, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Stops the agent turn running on this film, from any window. The turn saves its answer as stopped. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  return Response.json({ stopped: stopLive(id) });
}
