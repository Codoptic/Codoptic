import { notFound } from '@/lib/costudio/api';
import { chatState } from '@/lib/costudio/chat';
import { PROJECT_ID, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The film's saved chat, and whether a turn runs on it now with its latest tool line. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  return Response.json(await chatState(id));
}
