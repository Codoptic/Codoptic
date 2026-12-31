import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, readProject, trashProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Moves the film to the trash. Nothing is deleted: it comes back with restore. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  await trashProject(id);
  return Response.json({ ok: true });
}
